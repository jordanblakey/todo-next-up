import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  parseTodoFile,
  writeStandardizedTodo,
  resolveTodoPath,
  normalizeEffort,
  normalizeTime,
  normalizeImpact,
  clampRating,
  formatTaskLine,
} from './todo-parser.mjs';
import { prioritizeTasks, ENERGY_LEVELS, TIME_AVAIL_OPTIONS } from './prioritizer.mjs';
import {
  hasConversationService,
  getConversationStatus,
  createTaskConversation,
} from './conversations.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const DEFAULT_HTML_PATH = path.join(PLUGIN_ROOT, 'dist', 'app.html');
const APP_URI = 'ui://todo-next-up/app.html';

function parseDataDir() {
  const arg = process.argv.find((a) => a.startsWith('--data-dir='));
  return arg ? arg.slice('--data-dir='.length) : path.join(PLUGIN_ROOT, '.data');
}

const DATA_DIR = parseDataDir();
const STATE_PATH = path.join(DATA_DIR, 'state.json');

async function loadState() {
  try {
    const raw = await fs.readFile(STATE_PATH, 'utf8');
    return JSON.parse(raw);
  } catch {
    return { todoPath: null, energy: 'medium', availableTime: '2h+' };
  }
}

async function saveState(patch) {
  const cur = await loadState();
  const next = { ...cur, ...patch };
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(STATE_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

/**
 * Convert a file:// URI to a local filesystem path.
 */
function fileUriToPath(uri) {
  try {
    const u = new URL(uri);
    if (u.protocol !== 'file:') return null;
    let p = decodeURIComponent(u.pathname);
    if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) {
      p = p.slice(1);
    }
    return path.normalize(p);
  } catch {
    return null;
  }
}

/**
 * Scan ~/Projects (depth <= 3) for TODO.md files as a helpful fallback.
 */
async function discoverTodoFiles() {
  const home = process.env.USERPROFILE || process.env.HOME;
  if (!home) return [];
  const roots = [path.join(home, 'Projects')];
  const found = [];

  async function walk(dir, depth) {
    if (depth > 3 || found.length >= 15) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isFile() && /^todo\.md$/i.test(ent.name)) {
        found.push(path.join(dir, ent.name));
      } else if (
        ent.isDirectory() &&
        !ent.name.startsWith('.') &&
        ent.name !== 'node_modules' &&
        ent.name !== 'dist' &&
        ent.name !== 'build'
      ) {
        await walk(path.join(dir, ent.name), depth + 1);
      }
    }
  }

  for (const r of roots) {
    await walk(r, 0);
  }
  return found;
}

/**
 * Resolve the active TODO.md path from explicit arg, MCP roots, saved state, or cwd (excluding PLUGIN_ROOT).
 */
async function getActiveTodoPath(explicitPath) {
  if (explicitPath) {
    const resolved = await resolveTodoPath(explicitPath);
    await saveState({ todoPath: resolved });
    return resolved;
  }

  // 1. Check MCP client workspace roots if supported
  try {
    const caps = server.server.getClientCapabilities?.();
    if (caps?.roots) {
      const { roots } = await server.server.listRoots();
      for (const r of roots || []) {
        const dir = fileUriToPath(r.uri);
        if (!dir || path.resolve(dir) === PLUGIN_ROOT) continue;
        const candidate = await resolveTodoPath(null, dir);
        try {
          await fs.access(candidate);
          await saveState({ todoPath: candidate });
          return candidate;
        } catch {
          // continue
        }
      }
    }
  } catch {
    // Client does not support roots/list
  }

  // 2. Check cwd only if it's not PLUGIN_ROOT
  if (path.resolve(process.cwd()) !== PLUGIN_ROOT) {
    const cwdCandidate = await resolveTodoPath(null, process.cwd());
    try {
      await fs.access(cwdCandidate);
      await saveState({ todoPath: cwdCandidate });
      return cwdCandidate;
    } catch {
      // continue
    }
  }

  // 3. Fall back to last saved todoPath
  const state = await loadState();
  if (state.todoPath) return state.todoPath;

  // 4. Auto-discover first TODO.md under ~/Projects if available
  const discovered = await discoverTodoFiles();
  if (discovered.length > 0) {
    await saveState({ todoPath: discovered[0] });
    return discovered[0];
  }

  return path.join(process.cwd(), 'TODO.md');
}

/**
 * Refresh live conversation status for all open tasks that have a tracked conv ID.
 * If ConversationService confirms a conversation was deleted/archived, clear its stale conv ID.
 */
async function syncTrackedConversations(parsed) {
  if (!hasConversationService()) {
    return {};
  }
  const statuses = {};
  let dirty = false;

  const tracked = parsed.tasks.filter((t) => !t.done && t.meta.conv);
  await Promise.all(
    tracked.map(async (task) => {
      const convId = task.meta.conv;
      const status = await getConversationStatus(convId);
      if (status) {
        statuses[convId] = status;
      } else {
        // Conversation no longer exists or was archived -> detach stale ID
        task.meta.conv = null;
        task._dirty = true;
        dirty = true;
      }
    }),
  );

  if (dirty) {
    await writeStandardizedTodo(parsed, { standardizeAll: false });
  }
  return statuses;
}

async function buildBoardPayload({ todoPath, energy, availableTime, autoSweep = true }) {
  const state = await loadState();
  const activeEnergy = ENERGY_LEVELS.includes(energy) ? energy : (state.energy || 'medium');
  const activeTime = TIME_AVAIL_OPTIONS.includes(availableTime)
    ? availableTime
    : (TIME_AVAIL_OPTIONS.includes(state.availableTime) ? state.availableTime : '2h+');
  if (energy || availableTime) {
    await saveState({
      ...(energy ? { energy: activeEnergy } : {}),
      ...(availableTime ? { availableTime: activeTime } : {}),
    });
  }

  const resolvedPath = await getActiveTodoPath(todoPath);
  let parsed = await parseTodoFile(resolvedPath);

  if (autoSweep) {
    const { changed } = await writeStandardizedTodo(parsed, { standardizeAll: true });
    if (changed) {
      parsed = await parseTodoFile(resolvedPath);
    }
  }

  const convStatuses = await syncTrackedConversations(parsed);
  const prioritized = prioritizeTasks(parsed.tasks, {
    energy: activeEnergy,
    availableTime: activeTime,
  });

  const attachStatus = (task) => ({
    ...task,
    convStatus: task.meta.conv ? convStatuses[task.meta.conv] || null : null,
  });

  const discoveredPaths = await discoverTodoFiles();
  let mtimeMs = 0;
  try {
    const st = await fs.stat(parsed.filePath);
    mtimeMs = st.mtimeMs;
  } catch {
    // file may not exist yet
  }

  return {
    todoPath: parsed.filePath,
    exists: parsed.exists,
    mtimeMs,
    discoveredPaths,
    energy: prioritized.energy,
    availableTime: prioritized.availableTime,
    unstandardizedCount: parsed.unstandardizedCount,
    doneCount: prioritized.doneCount,
    totalOpen: prioritized.allOpen.length,
    canSpawnViaServer: hasConversationService(),
    top5: prioritized.top5.map(attachStatus),
    allOpen: prioritized.allOpen.map(attachStatus),
  };
}

function buildTaskPrompt(task, todoPath) {
  const lines = [
    `Work on the following prioritized TODO item from \`${todoPath}\`:`,
    '',
    `**Task:** ${task.title}`,
    `**Section:** ${task.section}`,
    `**Priority Metadata:** Effort \`${task.meta.effort}\` | Est. Time \`${task.meta.time}\` | Fun \`${task.meta.fun}/5\` | Impact \`${task.meta.impact || 'P2'}\``,
  ];
  if (task.details && task.details.length > 0) {
    lines.push('', '**Details / Subtasks:**');
    for (const d of task.details) {
      lines.push(`- ${d.replace(/^[-*]\s+/, '')}`);
    }
  }
  lines.push(
    '',
    'When finished, mark the task `[x]` in `TODO.md` and summarize what was implemented and verified.',
  );
  return lines.join('\n');
}

function formatSummaryText(board) {
  if (!board.exists) {
    return `No TODO.md found at ${board.todoPath}. Open the Next Up panel or run sweep_todo to initialize it.`;
  }
  if (board.top5.length === 0) {
    return `All tasks in ${board.todoPath} are complete! (${board.doneCount} done)`;
  }
  const lines = [
    `TODO.md Next Top 5 (energy: ${board.energy}, time: ${board.availableTime}) from ${board.todoPath}:`,
    ...board.top5.map((t, i) => {
      const convPart = t.meta.conv
        ? ` — [Tracked Conversation](conversation://${t.meta.conv})`
        : '';
      return `${i + 1}. [${t.score}pts] ${t.title} (Effort: ${t.meta.effort}, Time: ${t.meta.time}, Fun: ${t.meta.fun}/5, Impact: ${t.meta.impact || 'P2'})${convPart}`;
    }),
  ];
  if (board.unstandardizedCount > 0) {
    lines.push('', `${board.unstandardizedCount} open task(s) are not yet in standard format. Run sweep_todo to standardize TODO.md.`);
  }
  return lines.join('\n');
}

const server = new McpServer({
  name: 'todo-next-up',
  version: '1.0.0',
});

// UI Resource
server.registerResource(
  'TODO.md Next App',
  APP_URI,
  {
    mimeType: 'text/html;profile=mcp-app',
    description: 'Interactive Next Up task prioritization & conversation launcher UI',
  },
  async () => {
    const htmlPath = process.env.TODO_NEXT_UP_HTML || DEFAULT_HTML_PATH;
    const html = await fs.readFile(htmlPath, 'utf8');
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
          _meta: {
            ui: { prefersBorder: false },
          },
        },
      ],
    };
  },
);

// 1. Primary entrypoint tool (aux_pane + global + inline)
server.registerTool(
  'open_next_up',
  {
    title: 'TODO.md Next',
    description:
      'Opens the TODO.md Next prioritization panel, showing the top 5 tasks ranked by effort, implementation time, fun, and importance, plus tracked conversations.',
    inputSchema: {
      todoPath: z.string().optional().describe('Optional path to TODO.md'),
      energy: z
        .enum(['low', 'medium', 'high'])
        .optional()
        .describe('Current energy level'),
      availableTime: z
        .enum(['30m', '2h', '2h+'])
        .optional()
        .describe('Time available to work'),
      autoSweep: z
        .boolean()
        .optional()
        .describe('If true, automatically rewrites unstandardized TODO.md items to standard format'),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'TODO.md Next', hideFloatingComposer: true },
          { type: 'global', title: 'TODO.md Next' },
        ],
      },
    },
  },
  async (args = {}) => {
    const board = await buildBoardPayload(args);
    return {
      content: [{ type: 'text', text: formatSummaryText(board) }],
      structuredContent: board,
    };
  },
);

// 2. Sweep & standardize TODO.md
server.registerTool(
  'sweep_todo',
  {
    title: 'Triage & Standardize TODO.md',
    description:
      'Triages and standardizes any TODO.md (including messy bulleted, numbered, or unformatted action lists in a new repo): auto-bolds titles, estimates missing effort/time/fun/impact (P0-P3), places `todo: [...]` immediately after **Title** on both open and [x] done items, and separates Triage, P0-P3, and Done with `---` horizontal rules.',
    inputSchema: {
      todoPath: z.string().optional().describe('Optional path to TODO.md'),
      energy: z.enum(['low', 'medium', 'high']).optional(),
      availableTime: z.enum(['30m', '2h', '2h+']).optional(),
    },
    _meta: {
      ui: { resourceUri: APP_URI, visibility: ['model', 'app'] },
    },
  },
  async (args = {}) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    const parsed = await parseTodoFile(resolvedPath);
    const beforeUnstandardized = parsed.unstandardizedCount;
    const { changed } = await writeStandardizedTodo(parsed, { standardizeAll: true });
    const board = await buildBoardPayload({
      todoPath: resolvedPath,
      energy: args.energy,
      availableTime: args.availableTime,
      autoSweep: true,
    });
    const note = changed
      ? `Swept and standardized ${beforeUnstandardized} task(s) in ${resolvedPath}.`
      : `TODO.md at ${resolvedPath} is already in standard format.`;
    return {
      content: [{ type: 'text', text: `${note}\n\n${formatSummaryText(board)}` }],
      structuredContent: board,
    };
  },
);

// 3. App-only tool: update task metadata or toggle done directly in TODO.md
server.registerTool(
  'update_todo_meta',
  {
    title: 'Update Todo Metadata',
    description: 'Updates effort, time, fun, importance, or done state for a task in TODO.md.',
    inputSchema: {
      todoPath: z.string().optional(),
      taskId: z.string(),
      effort: z.enum(['XS', 'S', 'M', 'L', 'XL']).optional(),
      time: z.string().optional(),
      fun: z.number().min(1).max(5).optional(),
      impact: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
      done: z.boolean().optional(),
      preset: z.enum(['balanced', 'quick_wins', 'high_impact', 'max_fun']).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    const parsed = await parseTodoFile(resolvedPath);
    const task = parsed.tasks.find((t) => t.id === args.taskId);
    if (!task) {
      throw new Error(`Task ${args.taskId} not found in ${resolvedPath}`);
    }

    if (args.effort !== undefined) task.meta.effort = normalizeEffort(args.effort);
    if (args.time !== undefined) task.meta.time = normalizeTime(args.time, task.meta.effort);
    if (args.fun !== undefined) task.meta.fun = clampRating(args.fun, task.meta.fun);
    if (args.impact !== undefined) task.meta.impact = normalizeImpact(args.impact, task.meta.impact);

    if (args.done !== undefined) {
      task.done = args.done;
      const checkbox = args.done ? '[x]' : '[ ]';
      if (args.done) {
        // Clear tracked conversation when task is completed
        task.meta.conv = null;
      }
      parsed.lines[task.lineIndex] = formatTaskLine(checkbox, task.cleanBody, task.meta);
      await fs.writeFile(parsed.filePath, parsed.lines.join(parsed.eol), 'utf8');
    } else {
      task._dirty = true;
      await writeStandardizedTodo(parsed, { standardizeAll: false });
    }

    const board = await buildBoardPayload({
      todoPath: resolvedPath,
      energy: args.energy,
      availableTime: args.availableTime,
    });
    return {
      content: [{ type: 'text', text: `Updated task "${task.title}"` }],
      structuredContent: board,
    };
  },
);

// 4. Launch or reuse a tracked conversation for a todo item
server.registerTool(
  'launch_todo_conversation',
  {
    title: 'Launch or Reuse Todo Conversation',
    description:
      'Reuses the existing tracked conversation for a TODO item if it still exists, or spawns a new conversation with the task context injected and records its ID in TODO.md.',
    inputSchema: {
      todoPath: z.string().optional(),
      taskId: z.string().optional().describe('Task ID to launch'),
      rank: z.number().min(1).max(5).optional().describe('Or 1-based Top 5 rank'),
      preset: z.enum(['balanced', 'quick_wins', 'high_impact', 'max_fun']).optional(),
      forceNew: z.boolean().optional().describe('Force spawning a new conversation even if one is tracked'),
      model: z.string().optional().describe('Optional model tier/ID (defaults to flash)'),
    },
    _meta: {
      ui: { visibility: ['model', 'app'] },
    },
  },
  async (args = {}) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    const parsed = await parseTodoFile(resolvedPath);
    await syncTrackedConversations(parsed);

    let task = null;
    if (args.taskId) {
      task = parsed.tasks.find((t) => !t.done && t.id === args.taskId);
    } else if (args.rank) {
      const { top5 } = prioritizeTasks(parsed.tasks, args.preset || 'balanced');
      task = top5[args.rank - 1] || null;
    }

    if (!task) {
      throw new Error('Matching open task not found in TODO.md');
    }

    // Reuse existing tracked conversation if present and not forcing new
    if (task.meta.conv && !args.forceNew) {
      const status = hasConversationService()
        ? await getConversationStatus(task.meta.conv)
        : { id: task.meta.conv, title: task.title, runState: 'UNKNOWN' };

      if (status) {
        const board = await buildBoardPayload({
      todoPath: resolvedPath,
      energy: args.energy,
      availableTime: args.availableTime,
    });
        return {
          content: [
            {
              type: 'text',
              text: `Reusing tracked conversation for "${task.title}": [${status.title}](conversation://${task.meta.conv}) (${status.runState})`,
            },
          ],
          structuredContent: {
            reused: true,
            conversationId: task.meta.conv,
            convStatus: status,
            task,
            board,
          },
        };
      }
    }

    const promptText = buildTaskPrompt(task, resolvedPath);

    if (hasConversationService()) {
      const created = await createTaskConversation({
        title: `Todo: ${task.title}`,
        promptText,
        model: args.model || 'flash',
      });
      task.meta.conv = created.id;
      task._dirty = true;
      await writeStandardizedTodo(parsed, { standardizeAll: false });
      const board = await buildBoardPayload({
      todoPath: resolvedPath,
      energy: args.energy,
      availableTime: args.availableTime,
    });

      return {
        content: [
          {
            type: 'text',
            text: `Spawned new conversation for "${task.title}": [${created.title}](conversation://${created.id})`,
          },
        ],
        structuredContent: {
          reused: false,
          createdByServer: true,
          conversationId: created.id,
          convStatus: created,
          task,
          board,
        },
      };
    }

    // Fallback when LS env vars are not present in MCP server process:
    // the MCP App UI will call app.sendMessage({ target: "new" }) and then link_todo_conversation.
    return {
      content: [
        {
          type: 'text',
          text: `Prepared prompt for "${task.title}" (needs client conversation spawn).`,
        },
      ],
      structuredContent: {
        reused: false,
        needsClientSpawn: true,
        promptText,
        task,
      },
    };
  },
);

// 5. App-only tool: persist or clear a conversationId on a task in TODO.md
server.registerTool(
  'link_todo_conversation',
  {
    title: 'Link Conversation to Todo',
    description: 'Stores or clears the tracked conversationId on a task in TODO.md.',
    inputSchema: {
      todoPath: z.string().optional(),
      taskId: z.string(),
      conversationId: z.string().nullable(),
      preset: z.enum(['balanced', 'quick_wins', 'high_impact', 'max_fun']).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    const parsed = await parseTodoFile(resolvedPath);
    const task = parsed.tasks.find((t) => !t.done && t.id === args.taskId);
    if (!task) {
      throw new Error(`Open task ${args.taskId} not found in ${resolvedPath}`);
    }
    task.meta.conv = args.conversationId || null;
    task._dirty = true;
    await writeStandardizedTodo(parsed, { standardizeAll: false });
    const board = await buildBoardPayload({
      todoPath: resolvedPath,
      energy: args.energy,
      availableTime: args.availableTime,
    });
    return {
      content: [{ type: 'text', text: `Linked conversation ${args.conversationId || 'none'} to "${task.title}"` }],
      structuredContent: board,
    };
  },
);

// 6. App-only tool: rebuild dist/app.html from ui/app.ts + ui/template.html for fast UI iteration
server.registerTool(
  'debug_rebuild_ui',
  {
    title: 'Rebuild UI Bundle',
    description: 'Re-bundles ui/app.ts and ui/template.html into dist/app.html.',
    inputSchema: {},
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async () => {
    const buildScript = path.join(PLUGIN_ROOT, 'scripts', 'build-ui.mjs');
    const { stdout, stderr } = await execFileAsync(process.execPath, [buildScript], {
      cwd: PLUGIN_ROOT,
    });
    const html = await fs.readFile(DEFAULT_HTML_PATH, 'utf8');
    const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/i);
    const scriptMatch = html.match(/<script type="module">([\s\S]*?)<\/script>/i);
    return {
      content: [{ type: 'text', text: (stdout || stderr || 'Rebuilt dist/app.html').trim() }],
      structuredContent: {
        rebuilt: true,
        bytes: html.length,
        css: styleMatch ? styleMatch[1] : null,
        js: scriptMatch ? scriptMatch[1] : null,
      },
    };
  },
);

// 7. App-only tool: lightweight 1s mtime-gated poll
server.registerTool(
  'poll_todo',
  {
    title: 'Poll TODO.md',
    description: 'Checks TODO.md mtimeMs and returns updated board only when changed.',
    inputSchema: {
      todoPath: z.string().optional(),
      lastMtimeMs: z.number().optional(),
      energy: z.enum(['low', 'medium', 'high']).optional(),
      availableTime: z.enum(['30m', '2h', '2h+']).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args = {}) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    let mtimeMs = 0;
    try {
      const st = await fs.stat(resolvedPath);
      mtimeMs = st.mtimeMs;
    } catch {
      mtimeMs = 0;
    }
    if (args.lastMtimeMs !== undefined && mtimeMs === args.lastMtimeMs) {
      return {
        content: [{ type: 'text', text: 'unchanged' }],
        structuredContent: { changed: false, mtimeMs },
      };
    }
    const board = await buildBoardPayload({
      todoPath: resolvedPath,
      energy: args.energy,
      availableTime: args.availableTime,
    });
    return {
      content: [{ type: 'text', text: 'changed' }],
      structuredContent: { changed: true, board },
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
