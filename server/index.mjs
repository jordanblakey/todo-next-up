import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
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
  normalizeType,
  clampRating,
  formatTaskHeader,
  formatTaskAnnotation,
  estimateTaskMeta,
} from './todo-parser.mjs';
import { prioritizeTasks, ENERGY_LEVELS, TIME_AVAIL_OPTIONS } from './prioritizer.mjs';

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
    return { todoPath: null, energy: 'medium', availableTime: '2h+', autoPoll: true, autoTriage: true, debugUnlocked: false };
  }
}

async function saveState(patch) {
  const cur = await loadState();
  const next = { ...cur, ...patch };
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(STATE_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

const todoWriteQueues = new Map();
async function withTodoWriteLock(filePath, fn) {
  const key = path.resolve(filePath || '');
  const prev = todoWriteQueues.get(key) || Promise.resolve();
  let release;
  const cur = new Promise((r) => { release = r; });
  todoWriteQueues.set(key, prev.then(() => cur));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (todoWriteQueues.get(key) === cur) {
      todoWriteQueues.delete(key);
    }
  }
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

async function buildBoardPayload({ todoPath, energy, availableTime, autoSweep }) {
  const state = await loadState();
  const activeEnergy = ENERGY_LEVELS.includes(energy) ? energy : (state.energy || 'medium');
  const activeTime = TIME_AVAIL_OPTIONS.includes(availableTime)
    ? availableTime
    : (TIME_AVAIL_OPTIONS.includes(state.availableTime) ? state.availableTime : '2h+');
  const shouldAutoTriage = autoSweep !== undefined ? autoSweep : true;
  if (energy || availableTime) {
    await saveState({
      ...(energy ? { energy: activeEnergy } : {}),
      ...(availableTime ? { availableTime: activeTime } : {}),
    });
  }

  const resolvedPath = await getActiveTodoPath(todoPath);
  let parsed = await parseTodoFile(resolvedPath);

  if (shouldAutoTriage) {
    const { changed } = await writeStandardizedTodo(parsed, { standardizeAll: true });
    if (changed) {
      parsed = await parseTodoFile(resolvedPath);
    }
  }

  const prioritized = prioritizeTasks(parsed.tasks, {
    energy: activeEnergy,
    availableTime: activeTime,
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
    autoPoll: true,
    autoTriage: true,
    debugUnlocked: Boolean(state.debugUnlocked),
    unstandardizedCount: parsed.unstandardizedCount,
    doneCount: prioritized.doneCount,
    unestimatedCount: parsed.tasks.filter((t) => !t.done && t.meta.timeApprox).length,
    totalOpen: prioritized.allOpen.length,
    top5: prioritized.top5,
    allOpen: prioritized.allOpen,
    doneTasks: prioritized.doneTasks,
  };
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
      return `${i + 1}. [${t.score}pts] ${t.title} (Joy: ${t.meta.fun}/5, Impact: ${t.meta.impact || 'P2'}, Energy: ${t.meta.effort}, Time: ${t.meta.time})`;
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
    description: 'Interactive Next Up task prioritization panel',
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
      'Opens the TODO.md Next prioritization panel, showing the top 5 tasks ranked by effort, implementation time, fun, and importance.',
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
      title: z.string().min(1).optional(),
      type: z.enum(['bug', 'feature', 'polish', 'refactor', 'chore', 'docs', 'planning', 'research']).optional(),
      effort: z.enum(['XS', 'S', 'M', 'L', 'XL']).optional(),
      time: z.string().optional(),
      fun: z.number().min(1).max(5).optional(),
      impact: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
      done: z.boolean().optional(),
      inProgress: z.boolean().optional(),
      energy: z.enum(['low', 'medium', 'high']).optional(),
      availableTime: z.enum(['30m', '2h', '2h+']).optional(),
      preset: z.enum(['balanced', 'quick_wins', 'high_impact', 'max_fun']).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    return withTodoWriteLock(resolvedPath, async () => {
      const parsed = await parseTodoFile(resolvedPath);
      const task = parsed.tasks.find((t) => t.id === args.taskId);
      if (!task) {
        throw new Error(`Task ${args.taskId} not found in ${resolvedPath}`);
      }

      if (args.title !== undefined) {
        const cleanTitle = String(args.title).trim().replace(/\*\*/g, '');
        if (!cleanTitle) {
          throw new Error('Task title cannot be empty');
        }
        const boldRe = /^\*\*[^*]+\*\*/;
        task.cleanBody = boldRe.test(task.cleanBody)
          ? task.cleanBody.replace(boldRe, `**${cleanTitle}**`)
          : `**${cleanTitle}**`;
        task.title = cleanTitle;
      }
      if (args.type !== undefined) task.meta.type = normalizeType(args.type, task.meta.type);
      if (args.effort !== undefined) task.meta.effort = normalizeEffort(args.effort);
      if (args.time !== undefined) {
        task.meta.time = normalizeTime(args.time, task.meta.effort);
        task.meta.timeApprox = false;
      }
      if (args.fun !== undefined) task.meta.fun = clampRating(args.fun, task.meta.fun);
      if (args.impact !== undefined) task.meta.impact = normalizeImpact(args.impact, task.meta.impact);

      if (args.done !== undefined || args.inProgress !== undefined) {
        if (args.done !== undefined) {
          task.done = args.done;
          if (args.done) task.inProgress = false;
        }
        if (args.inProgress !== undefined) {
          task.inProgress = args.inProgress;
          if (args.inProgress) task.done = false;
        }
        const checkbox = task.done ? '[x]' : task.inProgress ? '[-]' : '[ ]';
        if (task.done) {
          task.meta.conv = null;
        }
        const headerLine = formatTaskHeader(checkbox, task.cleanBody);
        const annotationLine = formatTaskAnnotation(task.meta);
        parsed.lines[task.lineIndex] = headerLine;
        if (task.metaLineIndex !== null && task.metaLineIndex !== undefined) {
          parsed.lines[task.metaLineIndex] = annotationLine;
        } else {
          parsed.lines.splice(task.lineIndex + 1, 0, annotationLine);
        }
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
    });
  },
);

// 3b. App-only tool: add a new task directly to TODO.md
server.registerTool(
  'add_todo',
  {
    title: 'Add Todo',
    description: 'Creates a new standardized task in TODO.md under its Impact section.',
    inputSchema: {
      todoPath: z.string().optional(),
      title: z.string().min(1),
      details: z.string().optional(),
      type: z.enum(['bug', 'feature', 'polish', 'refactor', 'chore', 'docs', 'planning', 'research']).optional(),
      effort: z.enum(['XS', 'S', 'M', 'L', 'XL']).optional(),
      time: z.string().optional(),
      fun: z.number().min(1).max(5).optional(),
      impact: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
      energy: z.enum(['low', 'medium', 'high']).optional(),
      availableTime: z.enum(['30m', '2h', '2h+']).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    const cleanTitle = String(args.title || '').trim().replace(/\*\*/g, '');
    if (!cleanTitle) {
      throw new Error('Task title is required');
    }
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    return withTodoWriteLock(resolvedPath, async () => {
      const parsed = await parseTodoFile(resolvedPath);
      const detailLines = String(args.details || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => (line.startsWith('- ') || line.startsWith('* ') ? line : `- ${line}`));

      const estimated = estimateTaskMeta(`**${cleanTitle}**`, detailLines, 'Triage');
      const effort = args.effort ? normalizeEffort(args.effort) : estimated.effort;
      const time = args.time ? normalizeTime(args.time, effort) : estimated.time;
      const impact = args.impact ? normalizeImpact(args.impact, estimated.impact) : estimated.impact;
      const fun = args.fun !== undefined ? clampRating(args.fun, estimated.fun) : estimated.fun;
      const type = args.type ? normalizeType(args.type, estimated.type) : estimated.type;

      parsed.tasks.push({
        id: `new:${Date.now()}`,
        lineIndex: -1,
        metaLineIndex: null,
        section: impact,
        done: false,
        inProgress: false,
        standardized: true,
        estimated: false,
        inTriage: false,
        title: cleanTitle,
        summary: detailLines[0] || '',
        cleanBody: `**${cleanTitle}**`,
        meta: {
          effort,
          time,
          fun,
          impact,
          type,
          conv: null,
          timeApprox: !args.time,
        },
        details: detailLines,
      });

      await writeStandardizedTodo(parsed, { standardizeAll: true });

      const board = await buildBoardPayload({
        todoPath: resolvedPath,
        energy: args.energy,
        availableTime: args.availableTime,
        autoSweep: false,
      });
      return {
        content: [{ type: 'text', text: `Added task "${cleanTitle}"` }],
        structuredContent: board,
      };
    });
  },
);

// 3c. App-only tool: open the selected TODO.md file in the editor / OS handler for direct editing
server.registerTool(
  'open_todo_file',
  {
    title: 'Open TODO.md File',
    description: 'Opens the selected TODO.md file in the IDE/editor for direct editing.',
    inputSchema: {
      todoPath: z.string().optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args = {}) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    const localIdeCmd = process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity IDE', 'bin', 'antigravity-ide.cmd')
      : null;
    const editors = [
      ...(localIdeCmd ? [{ cmd: localIdeCmd, args: ['--reuse-window', resolvedPath], isCmd: true }] : []),
      { cmd: 'antigravity-ide', args: ['--reuse-window', resolvedPath], isCmd: process.platform === 'win32' },
      { cmd: 'antigravity', args: ['--reuse-window', resolvedPath], isCmd: process.platform === 'win32' },
      { cmd: 'code', args: ['--reuse-window', resolvedPath], isCmd: process.platform === 'win32' },
    ];
    let openedVia = null;

    for (const entry of editors) {
      try {
        if (path.isAbsolute(entry.cmd)) {
          await fs.access(entry.cmd);
        }
        if (process.platform === 'win32' && entry.isCmd) {
          const quotedArgs = entry.args.map((a) => `"${a}"`).join(' ');
          const inner = `"${entry.cmd}" ${quotedArgs}`;
          await execFileAsync('cmd.exe', ['/d', '/s', '/c', `"${inner}"`], {
            windowsHide: true,
            windowsVerbatimArguments: true,
            timeout: 8000,
          });
        } else {
          await execFileAsync(entry.cmd, entry.args, {
            windowsHide: true,
            timeout: 8000,
          });
        }
        openedVia = path.basename(entry.cmd);
        break;
      } catch {
        // try next editor CLI
      }
    }

    if (!openedVia) {
      if (process.platform === 'win32') {
        await execFileAsync('cmd', ['/c', 'start', '', resolvedPath], {
          windowsHide: true,
          timeout: 4000,
        });
        openedVia = 'start';
      } else if (process.platform === 'darwin') {
        await execFileAsync('open', [resolvedPath], { timeout: 4000 });
        openedVia = 'open';
      } else {
        await execFileAsync('xdg-open', [resolvedPath], { timeout: 4000 });
        openedVia = 'xdg-open';
      }
    }

    return {
      content: [{ type: 'text', text: `Opened ${resolvedPath} (${openedVia})` }],
      structuredContent: { opened: true, todoPath: resolvedPath, via: openedVia },
    };
  },
);

// 4. App-only tool: rebuild dist/app.html from ui/app.ts + ui/template.html for fast UI iteration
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

// 8. App-only tool: toggle global auto-poll setting
server.registerTool(
  'set_auto_poll',
  {
    title: 'Set Auto Poll',
    description: 'Persists global auto-poll enabled state.',
    inputSchema: {
      enabled: z.boolean(),
      todoPath: z.string().optional(),
      energy: z.enum(['low', 'medium', 'high']).optional(),
      availableTime: z.enum(['30m', '2h', '2h+']).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    await saveState({ autoPoll: args.enabled });
    const board = await buildBoardPayload({
      todoPath: args.todoPath,
      energy: args.energy,
      availableTime: args.availableTime,
    });
    return {
      content: [{ type: 'text', text: `Auto-poll ${args.enabled ? 'enabled' : 'disabled'}` }],
      structuredContent: board,
    };
  },
);

// 9. App-only tool: copy text to OS clipboard (bypasses iframe clipboard restrictions)
server.registerTool(
  'copy_to_clipboard',
  {
    title: 'Copy to Clipboard',
    description: 'Copies text to the system clipboard.',
    inputSchema: {
      text: z.string(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ text }) => {
    await new Promise((resolve, reject) => {
      const cmd = process.platform === 'win32' ? 'clip' : process.platform === 'darwin' ? 'pbcopy' : 'xclip';
      const args = process.platform === 'linux' ? ['-selection', 'clipboard'] : [];
      const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Clipboard exit ${code}`))));
      child.stdin.write(text, 'utf8');
      child.stdin.end();
    });
    return {
      content: [{ type: 'text', text: 'Copied to clipboard' }],
      structuredContent: { copied: true },
    };
  },
);

// 10. App-only tool: toggle global auto-triage setting
server.registerTool(
  'set_auto_triage',
  {
    title: 'Set Auto Triage',
    description: 'Persists global auto-triage enabled state.',
    inputSchema: {
      enabled: z.boolean(),
      todoPath: z.string().optional(),
      energy: z.enum(['low', 'medium', 'high']).optional(),
      availableTime: z.enum(['30m', '2h', '2h+']).optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    await saveState({ autoTriage: args.enabled });
    const board = await buildBoardPayload({
      todoPath: args.todoPath,
      energy: args.energy,
      availableTime: args.availableTime,
      autoSweep: args.enabled,
    });
    return {
      content: [{ type: 'text', text: `Auto-triage ${args.enabled ? 'enabled' : 'disabled'}` }],
      structuredContent: board,
    };
  },
);

// 10b. App-only tool: persist debug menu visibility
server.registerTool(
  'set_debug_unlocked',
  {
    title: 'Set Debug Menu Visibility',
    description: 'Persists whether the Debug menu button is unlocked in the header.',
    inputSchema: {
      enabled: z.boolean(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async (args) => {
    await saveState({ debugUnlocked: args.enabled });
    return {
      content: [{ type: 'text', text: `Debug menu ${args.enabled ? 'unlocked' : 'hidden'}` }],
      structuredContent: { debugUnlocked: args.enabled },
    };
  },
);

// 11. Agent-facing tools: replace fallback time guesses with real, per-task estimates
server.registerTool(
  'list_tasks_for_estimation',
  {
    title: 'List Tasks Needing Time Estimates',
    description:
      'Lists open TODO.md tasks whose time is only a rough fallback (written as time:~Xh), with title, type, energy, and details so you can estimate each one yourself. Set includeAll to re-estimate every open task. After estimating, call set_time_estimates.',
    inputSchema: {
      todoPath: z.string().optional(),
      includeAll: z.boolean().optional(),
    },
  },
  async (args = {}) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    const parsed = await parseTodoFile(resolvedPath);
    const tasks = parsed.tasks
      .filter((t) => !t.done && (args.includeAll || t.meta.timeApprox))
      .map((t) => ({
        taskId: t.id,
        title: t.title,
        type: t.meta.type,
        energy: t.meta.effort,
        currentTime: t.meta.time,
        details: t.details,
      }));
    return {
      content: [
        {
          type: 'text',
          text: tasks.length
            ? `${tasks.length} task(s) need a real time estimate. Estimate each realistically (e.g. 20m, 1h, 3h, 1d) from its title and details, then call set_time_estimates.\n\n${JSON.stringify(tasks, null, 2)}`
            : 'All open tasks already have real time estimates.',
        },
      ],
      structuredContent: { todoPath: resolvedPath, tasks },
    };
  },
);

server.registerTool(
  'set_time_estimates',
  {
    title: 'Set Time Estimates',
    description:
      'Writes real time estimates (e.g. "45m", "3h", "1d") into TODO.md for the given task IDs and clears their rough "~" marker.',
    inputSchema: {
      todoPath: z.string().optional(),
      estimates: z.array(z.object({ taskId: z.string(), time: z.string() })),
    },
  },
  async (args) => {
    const resolvedPath = await getActiveTodoPath(args.todoPath);
    const parsed = await parseTodoFile(resolvedPath);
    let updated = 0;
    for (const { taskId, time } of args.estimates) {
      const task = parsed.tasks.find((t) => t.id === taskId);
      if (!task) continue;
      task.meta.time = normalizeTime(time, task.meta.effort);
      task.meta.timeApprox = false;
      updated++;
    }
    await writeStandardizedTodo(parsed, { standardizeAll: true });
    return {
      content: [{ type: 'text', text: `Updated ${updated} time estimate(s) in ${resolvedPath}` }],
      structuredContent: { updated },
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
