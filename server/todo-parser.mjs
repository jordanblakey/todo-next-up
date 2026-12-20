import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const EFFORT_LEVELS = ['XS', 'S', 'M', 'L', 'XL'];

const DEFAULT_TIME_BY_EFFORT = {
  XS: '30m',
  S: '2h',
  M: '4h',
  L: '1d',
  XL: '3d',
};

/**
 * Normalize an effort string (including ranges like "M–L") to XS/S/M/L/XL.
 */
export function normalizeEffort(raw) {
  if (!raw) return 'M';
  const upper = String(raw).toUpperCase().trim();
  if (EFFORT_LEVELS.includes(upper)) return upper;
  // Handle ranges like "M-L" or "M–L" by picking the upper bound
  for (const lvl of [...EFFORT_LEVELS].reverse()) {
    if (upper.includes(lvl)) return lvl;
  }
  return 'M';
}

/**
 * Normalize a time string (e.g. "30m", "2h", "1d", "120") to a canonical short form.
 */
export function normalizeTime(raw, fallbackEffort = 'M') {
  if (!raw) return DEFAULT_TIME_BY_EFFORT[fallbackEffort] || '2h';
  const s = String(raw).trim().replace(/^~/, '').toLowerCase().replace(/\s+/g, '');
  if (/^\d+(\.\d+)?(m|min|mins)$/.test(s)) {
    return `${Math.max(5, Math.round(parseFloat(s)))}m`;
  }
  if (/^\d+(\.\d+)?(h|hr|hrs)$/.test(s)) {
    const val = parseFloat(s);
    return Number.isInteger(val) ? `${val}h` : `${val.toFixed(1)}h`;
  }
  if (/^\d+(\.\d+)?(d|day|days)$/.test(s)) {
    const val = parseFloat(s);
    return Number.isInteger(val) ? `${val}d` : `${val.toFixed(1)}d`;
  }
  if (/^\d+(\.\d+)?(w|wk|wks)$/.test(s)) {
    const val = parseFloat(s);
    return Number.isInteger(val) ? `${val}w` : `${val.toFixed(1)}w`;
  }
  if (/^\d+$/.test(s)) {
    return `${s}m`;
  }
  return DEFAULT_TIME_BY_EFFORT[fallbackEffort] || '2h';
}

/**
 * Clamp an integer rating between 1 and 5.
 */
export function clampRating(val, fallback = 3) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(5, Math.round(n)));
}

/**
 * Normalize impact to P0 | P1 | P2 | P3 (accepts P0-P3 or legacy 1-5 numbers).
 */
export function normalizeImpact(raw, fallback = 'P2') {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const s = String(raw).toUpperCase().trim();
  if (/^P[0-3]$/.test(s)) return s;
  const n = Number(s);
  if (Number.isFinite(n)) {
    if (n >= 5) return 'P0';
    if (n === 4) return 'P1';
    if (n === 3) return 'P2';
    return 'P3';
  }
  return fallback;
}

/**
 * Infer default P0-P3 impact from a section heading like "## P0 — Critical".
 */
function inferImpactFromSection(section) {
  const m = String(section || '').match(/\b(P[0-3])\b/i);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Heuristically estimate effort, time, fun, and impact (P0-P3) when metadata is absent.
 */
export function estimateTaskMeta(cleanBody, details, section) {
  const text = `${cleanBody} ${(details || []).join(' ')}`.toLowerCase();
  const detailCount = (details || []).length;

  // Effort + Time estimation
  let effort = 'M';
  if (/\b(typo|flag|toggle|disable|rename|config|constant|remove|bump|version)\b/.test(text) && detailCount <= 1) {
    effort = 'XS';
  } else if (/\b(webrtc|multiplayer|networking|p2p|architecture|overhaul|pipeline|rewrite|engine)\b/.test(text) || detailCount >= 5) {
    effort = 'L';
  } else if (/\b(fix|tweak|polish|badge|button|icon|sfx|tooltip|clamp|scroll)\b/.test(text) && detailCount <= 2) {
    effort = 'S';
  } else if (detailCount === 0 && cleanBody.length < 60) {
    effort = 'S';
  }
  const time = DEFAULT_TIME_BY_EFFORT[effort] || '2h';

  // Fun estimation (1..5)
  let fun = 3;
  if (/\b(gameplay|mode|deck|visual|shader|bokeh|audio|music|sfx|juice|animation|trail|ai|cpu|boss|fun)\b/.test(text)) {
    fun = 4;
  } else if (/\b(ci\/cd|butler|secret|release|debug|chore|cleanup|lint|export|readme)\b/.test(text)) {
    fun = 2;
  }

  // Impact estimation (P0..P3) is about value/leverage, never task category:
  // a bug, feature, or polish item can land in any tier.
  let impact = inferImpactFromSection(section);
  if (!impact) {
    if (/\b(crash|freeze|blocker|critical|broken|security|data loss|before release|before launch)\b/.test(text)) {
      impact = 'P0';
    } else if (/\b(steam|release|launch|ux|perf|fps|hitch|matchmaking|demo|unlock)\b/.test(text)) {
      impact = 'P1';
    } else if (/\b(brainstorm|discussion|idea|maybe|someday|nice to have)\b/.test(text)) {
      impact = 'P3';
    } else {
      impact = 'P2';
    }
  }

  return { effort, time, fun, impact, conv: null, type: estimateType(text), timeApprox: true };
}

/**
 * Parse legacy metadata such as "— *Effort: S | Value: High (Before Steam Demo)*".
 */
function parseLegacySuffix(body, section) {
  const legacyRe = /\s*[—–-]{1,2}\s*\*([^*]+)\*\s*$/;
  const match = body.match(legacyRe);
  if (!match) return null;

  const metaText = match[1];
  if (!/effort|value|time|fun|imp/i.test(metaText)) return null;

  let cleanBody = body.slice(0, match.index).trim();
  let effort = 'M';
  let impact = inferImpactFromSection(section);
  let fun = 3;
  let time = null;
  let note = '';

  const effortMatch = metaText.match(/effort\s*:\s*([A-Za-z–-]+)/i);
  if (effortMatch) {
    effort = normalizeEffort(effortMatch[1]);
  }

  const valueMatch = metaText.match(/value\s*:\s*([^|]+)/i);
  if (valueMatch) {
    const valStr = valueMatch[1].trim();
    const parenMatch = valStr.match(/\(([^)]+)\)/);
    if (parenMatch) {
      note = parenMatch[1].trim();
    }
    if (/critical|urgent|must/i.test(valStr)) impact = 'P0';
    else if (/high/i.test(valStr)) impact = note ? 'P0' : 'P1';
    else if (/med|medium/i.test(valStr)) impact = 'P2';
    else if (/low/i.test(valStr)) impact = 'P3';
  }

  const timeMatch = metaText.match(/time\s*:\s*([0-9.]+[mhdw])/i);
  if (timeMatch) time = normalizeTime(timeMatch[1], effort);
  else time = DEFAULT_TIME_BY_EFFORT[effort] || '2h';

  const funMatch = metaText.match(/fun\s*:\s*(\d)/i);
  if (funMatch) fun = clampRating(funMatch[1], 3);

  const impMatch = metaText.match(/imp(?:act|ortance)?\s*:\s*(P[0-3]|\d)/i);
  if (impMatch) impact = normalizeImpact(impMatch[1], impact);

  if (note && !cleanBody.includes(note)) {
    cleanBody = `${cleanBody} (${note})`;
  }

  return {
    cleanBody,
    meta: { effort, time, fun, impact, conv: null, timeApprox: !timeMatch },
  };
}

function parseTagContent(tagContent, section) {
  const pairs = tagContent.split('|').map((p) => p.trim()).filter(Boolean);
  const raw = {};
  for (const pair of pairs) {
    const idx = pair.indexOf(':');
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim().toLowerCase();
    const v = pair.slice(idx + 1).trim();
    raw[k] = v;
  }

  const effort = normalizeEffort(raw.energy ?? raw.effort);
  const time = normalizeTime(raw.time, effort);
  const fun = clampRating(raw.joy ?? raw.fun, 3);
  const impact = normalizeImpact(raw.impact ?? raw.imp, inferImpactFromSection(section));
  const conv = raw.conv || null;

  return {
    effort,
    time,
    fun,
    impact,
    conv,
    type: raw.type ? normalizeType(raw.type) : null,
    // A leading "~" (or a missing time) marks a rough fallback guess awaiting a real estimate.
    timeApprox: !raw.time || String(raw.time).trim().startsWith('~'),
  };
}

/**
 * Parse standard `todo: [effort:S | time:2h | fun:3 | impact:P0 | conv:abc]` tag
 * whether placed right after **Title** or at the end of the line.
 */
function parseStandardSuffix(body, section) {
  let cleanBody = null;
  let tagContent = null;

  // 1. Tag right after **Title**: "**Title** — `todo: [...]` — rest" or "**Title** — `todo: [...]`: rest"
  const afterTitleRe = /^(\*\*[^*]+\*\*)(?:\s*[—–-]{1,2}\s*|\s+)`todo:\s*\[([^\]]+)\]`(.*)$/;
  const m1 = body.match(afterTitleRe);
  if (m1) {
    tagContent = m1[2];
    const rest = m1[3].trim();
    cleanBody = rest ? `${m1[1].trim()} ${rest}` : m1[1].trim();
  } else {
    // 2. Tag at end of line: "... — `todo: [...]`"
    const endRe = /\s*[—–-]{1,2}\s*`todo:\s*\[([^\]]+)\]`\s*$/;
    const m2 = body.match(endRe);
    if (m2) {
      cleanBody = body.slice(0, m2.index).trim();
      tagContent = m2[1];
    }
  }

  if (!tagContent) return null;

  return {
    cleanBody,
    meta: parseTagContent(tagContent, section),
  };
}

/**
 * Format the task header line (bolding the title portion if unbolded) without inline annotation.
 */
export function formatTaskHeader(checkbox, cleanBody) {
  const boldSplit = cleanBody.match(/^(\*\*[^*]+\*\*)(.*)$/);
  if (boldSplit) {
    const titlePart = boldSplit[1].trim();
    const rest = boldSplit[2].trim();
    if (rest) {
      const normalizedRest = /^[—–:-]/.test(rest) ? rest : `— ${rest}`;
      return `- ${checkbox} ${titlePart} ${normalizedRest}`;
    }
    return `- ${checkbox} ${titlePart}`;
  }

  // Unbolded messy item: split on " — ", " - ", or ": " if present, otherwise bold the whole line
  const sepMatch = cleanBody.match(/^(.+?)(?:\s+[—–-]\s+|:\s+)(.+)$/);
  if (sepMatch) {
    const titlePart = `**${sepMatch[1].trim()}**`;
    const rest = sepMatch[2].trim();
    return `- ${checkbox} ${titlePart} — ${rest}`;
  }
  return `- ${checkbox} **${cleanBody.trim()}**`;
}

/**
 * Format the indented annotation line (`  - \`todo: [...]\``).
 */
export function formatTaskAnnotation(meta) {
  return `  - ${formatStandardSuffix(meta)}`;
}

/**
 * Format a task as [headerLine, annotationLine].
 */
export function formatTaskLines(checkbox, cleanBody, meta) {
  return [formatTaskHeader(checkbox, cleanBody), formatTaskAnnotation(meta)];
}

/**
 * Legacy single-line helper kept for callers expecting a single header string.
 */
export function formatTaskLine(checkbox, cleanBody, meta) {
  return formatTaskHeader(checkbox, cleanBody);
}

export const TASK_TYPES = ['bug', 'feature', 'polish', 'refactor', 'chore', 'docs', 'planning', 'research'];

export function normalizeType(raw, fallback = 'feature') {
  const s = String(raw ?? '').trim().toLowerCase();
  if (TASK_TYPES.includes(s)) return s;
  const aliases = { fix: 'bug', defect: 'bug', ui: 'polish', ux: 'polish', cleanup: 'refactor', plan: 'planning', spike: 'research', doc: 'docs', documentation: 'docs' };
  return aliases[s] || fallback;
}

/**
 * Heuristically classify a task as bug | feature | polish | refactor | chore | docs | planning | research.
 */
function estimateType(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(bug|crash|freeze|broken|glitch|regression|fix|fixes|drift|crackle|leak|error|hitch)\b/.test(t)) return 'bug';
  if (/\b(refactor|restructure|rename|simplify|cleanup|clean up)\b/.test(t)) return 'refactor';
  if (/\b(readme|docs|documentation|listing|changelog)\b/.test(t)) return 'docs';
  if (/\b(research|investigate|evaluate|spike|explore|prototype)\b/.test(t)) return 'research';
  if (/\b(plan|planning|brainstorm|discussion|roadmap|design|decide|strategy)\b/.test(t)) return 'planning';
  if (/\b(ci\/cd|build|export|deploy|release|dependency|version|setup|config|constant|flag|debug menu)\b/.test(t)) return 'chore';
  if (/\b(polish|tweak|animation|shader|sfx|visual|juice|feel|tooltip|badge|icon|hover)\b/.test(t)) return 'polish';
  return 'feature';
}

/**
 * Format standard metadata suffix in canonical order: type | joy | impact | energy | time.
 */
export function formatStandardSuffix(meta) {
  const effort = normalizeEffort(meta.energy ?? meta.effort);
  const time = normalizeTime(meta.time, effort);
  const fun = clampRating(meta.joy ?? meta.fun, 3);
  const impact = normalizeImpact(meta.impact ?? meta.imp, 'P2');
  const type = normalizeType(meta.type);
  const parts = [`type:${type}`, `joy:${fun}`, `impact:${impact}`, `energy:${effort}`, `time:${meta.timeApprox ? '~' : ''}${time}`];
  if (meta.conv) {
    parts.push(`conv:${meta.conv}`);
  }
  return `\`todo: [${parts.join(' | ')}]\``;
}

/**
 * Extract a clean display title from markdown task text.
 */
function extractTitle(cleanBody) {
  const boldMatch = cleanBody.match(/^\*\*([^*]+)\*\*(.*)$/);
  if (boldMatch) {
    return boldMatch[1].trim();
  }
  return cleanBody.replace(/\*\*/g, '').trim();
}

function makeTaskId(section, title) {
  return crypto
    .createHash('sha1')
    .update(`${section}::${title}`)
    .digest('hex')
    .slice(0, 10);
}

/**
 * Build a plain-text 1-line preview from a task's first detail line or inline description.
 */
function buildTaskSummary(details, cleanBody = '', title = '') {
  if (details && details.length > 0) {
    return details[0]
      .replace(/^([-*]|\d+\.)\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const plain = String(cleanBody || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain && title && plain.startsWith(title)) {
    const rest = plain.slice(title.length).replace(/^[\s:—–-]+/, '').trim();
    if (rest) return rest;
  }
  return '';
}

/**
 * Resolve TODO.md path in a workspace directory (case-insensitive).
 */
export async function resolveTodoPath(explicitPath, cwd = process.cwd()) {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }
  const candidates = ['TODO.md', 'todo.md', 'Todo.md'];
  for (const name of candidates) {
    const p = path.join(cwd, name);
    try {
      await fs.access(p);
      return p;
    } catch {
      // continue
    }
  }
  return path.join(cwd, 'TODO.md');
}

/**
 * Parse a TODO.md file into structured tasks while preserving all lines for lossless rewriting.
 */
export async function parseTodoFile(filePath) {
  let content = '';
  let exists = true;
  try {
    content = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      exists = false;
      content = `# TODO\n\n## Next Up\n\n`;
    } else {
      throw err;
    }
  }

  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/);

  return parseLinesToModel(filePath, exists, eol, lines);
}

function parseLinesToModel(filePath, exists, eol, lines) {
  let currentSection = 'General';
  const tasks = [];
  let activeTask = null;
  let unstandardizedCount = 0;
  let titleLine = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (i === 0 && /^#\s+/.test(line)) {
      titleLine = line;
      continue;
    }

    const headingMatch = line.match(/^##\s+(.+)$/);
    if (headingMatch) {
      activeTask = null;
      currentSection = headingMatch[1].trim();
      continue;
    }

    const taskMatch = line.match(/^(?:[-*]|\d+\.)\s+\[([ xX-])\]\s+(.+)$/);
    const plainBulletMatch = !taskMatch ? line.match(/^(?:[-*]|\d+\.)\s+(.+)$/) : null;
    if (taskMatch || plainBulletMatch) {
      const inDoneSection = /^done\b/i.test(currentSection);
      const mark = taskMatch ? taskMatch[1] : null;
      const done = mark !== null ? mark.toLowerCase() === 'x' : inDoneSection;
      const inProgress = mark === '-';
      const rawBody = (taskMatch ? taskMatch[2] : plainBulletMatch[1]).trim();

      let parsed = parseStandardSuffix(rawBody, currentSection);
      let standardized = Boolean(parsed);

      if (!parsed) {
        parsed = parseLegacySuffix(rawBody, currentSection);
      }

      const estimated = !parsed;

      activeTask = {
        id: '',
        lineIndex: i,
        metaLineIndex: null,
        section: currentSection,
        done,
        inProgress,
        standardized,
        estimated,
        inTriage: /\btriage\b/i.test(currentSection),
        title: '',
        summary: '',
        cleanBody: parsed ? parsed.cleanBody : rawBody,
        meta: parsed ? parsed.meta : null,
        details: [],
        rawLine: line,
      };
      activeTask.title = extractTitle(activeTask.cleanBody);
      activeTask.id = makeTaskId(currentSection, activeTask.title);
      tasks.push(activeTask);
      continue;
    }

    // Collect indented detail lines belonging to the active task
    if (activeTask) {
      if (/^\s+\S/.test(line)) {
        const metaLineMatch = line.match(/^\s+(?:[-*]\s+)?`todo:\s*\[([^\]]+)\]`\s*$/);
        if (metaLineMatch && !activeTask.meta) {
          activeTask.meta = parseTagContent(metaLineMatch[1], activeTask.section);
          activeTask.standardized = true;
          activeTask.estimated = false;
          activeTask.metaLineIndex = i;
        } else {
          activeTask.details.push(line.trim());
        }
      } else if (line.trim() === '') {
        activeTask = null;
      } else {
        activeTask = null;
      }
    }
  }

  for (const task of tasks) {
    if (!task.meta) {
      task.meta = estimateTaskMeta(task.cleanBody, task.details, task.section);
    }
    if (!task.meta.type) {
      task.meta.type = estimateType(`${task.cleanBody} ${task.details.join(' ')}`);
    }
    if (task.done && task.meta.conv) {
      task.meta.conv = null;
    }
    task.summary = buildTaskSummary(task.details, task.cleanBody, task.title);
  }

  // Recompute unstandardizedCount including done items that aren't in standard format
  unstandardizedCount = tasks.filter((t) => !t.standardized).length;

  return {
    filePath,
    exists,
    eol,
    titleLine,
    lines,
    tasks,
    unstandardizedCount,
  };
}

/**
 * Ensure canonical horizontal rules (`---`) separate Triage, the P0-P3 priority block, and Done.
 * Avoids inserting duplicates if a `---` already precedes the section heading.
 */
function ensureCanonicalHorizontalRules(lines) {
  const out = [];
  let changed = false;
  let seenPriorityArea = false;
  let seenAnyH2 = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h2Match = line.match(/^##\s+(.+)$/);

    if (h2Match) {
      const heading = h2Match[1].trim();
      const isTriage = /\btriage\b/i.test(heading);
      const isPriority = /\bP[0-3]\b/i.test(heading);
      const isDone = /^done\b/i.test(heading);

      let needsRule = false;
      if (isTriage && seenAnyH2) {
        needsRule = true;
      } else if (isPriority && !seenPriorityArea) {
        seenPriorityArea = true;
        if (seenAnyH2) needsRule = true;
      } else if (isDone && seenAnyH2) {
        needsRule = true;
      }

      if (needsRule) {
        // Check backwards past blank lines to see if a horizontal rule is already there
        let j = out.length - 1;
        while (j >= 0 && out[j].trim() === '') j--;
        const hasRule = j >= 0 && /^(-{3,}|\*{3,}|_{3,})$/.test(out[j].trim());
        if (!hasRule) {
          if (out.length > 0 && out[out.length - 1].trim() !== '') {
            out.push('');
          }
          out.push('---', '');
          changed = true;
        }
      }
      seenAnyH2 = true;
    }

    out.push(line);
  }

  return { lines: out, changed };
}

/**
 * Split a stream-of-consciousness prose paragraph into individual action-item strings.
 */
function splitProseIntoItems(paragraph) {
  return paragraph
    // Split on sentence boundaries (. ! ?) or conversational conjunctions (", also ", ", oh and ", "; ")
    .split(/(?<=[.!?])\s+|,\s+(?:also|oh\s+and|and\s+also)\s+|;\s+/i)
    .map((s) =>
      s
        .replace(/^(?:also|oh\s+and|and\s+also|oh,?|and)\s+/i, '')
        .replace(/^(?:need\s+to|we\s+should\s+(?:totally\s+)?|maybe\s+(?:add\s+)?)\s*/i, '')
        .replace(/[.]+$/, '')
        .trim(),
    )
    .filter((s) => s.length >= 4);
}

/**
 * Coerce stream-of-consciousness prose paragraphs into standardized `- [ ]` / `- [x]` items.
 */
function coerceProseParagraphs(lines) {
  const out = [];
  let changed = false;
  let currentSection = 'General';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      currentSection = h2[1].trim();
      out.push(line);
      continue;
    }

    const trimmed = line.trim();
    const isStructural =
      trimmed === '' ||
      /^#{1,6}\s+/.test(trimmed) ||
      /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) ||
      /^\*[^*]+\*$/.test(trimmed) ||
      /^(?:[-*]|\d+\.)\s+/.test(trimmed) ||
      /^\s+/.test(line) ||
      /^reference\b/i.test(trimmed);

    if (isStructural) {
      out.push(line);
      continue;
    }

    const parts = splitProseIntoItems(trimmed);
    if (parts.length > 0) {
      const inDone = /^done\b/i.test(currentSection);
      const checkbox = inDone ? '[x]' : '[ ]';
      for (const part of parts) {
        const meta = estimateTaskMeta(part, [], currentSection);
        if (inDone) meta.conv = null;
        out.push(...formatTaskLines(checkbox, part, meta));
      }
      changed = true;
    } else {
      out.push(line);
    }
  }

  return { lines: out, changed };
}

// Tier headings carry a plain-text importance label. Tiers express impact only, never
// task category: a bug, feature, or polish item can live in any tier (type: lives in the tag).
const CANONICAL_HEADINGS = {
  Triage: '## Triage',
  P0: '## P0 — Critical',
  P1: '## P1 — High',
  P2: '## P2 — Medium',
  P3: '## P3 — Low',
  Done: '## Done',
};

function detectExistingCanonicalHeadings() {
  return { ...CANONICAL_HEADINGS };
}

/**
 * Rebuild TODO.md into canonical order:
 *   # Title
 *   ## Triage
 *   ---
 *   ## P0 .. ## P3 (all open items slotted by impact)
 *   ---
 *   ## Done (all [x] items)
 */
function buildCanonicalDocument(parsed) {
  const headings = detectExistingCanonicalHeadings(parsed.lines);
  const title = parsed.titleLine || '# TODO';

  const buckets = { P0: [], P1: [], P2: [], P3: [], Done: [] };
  for (const task of parsed.tasks) {
    const checkbox = task.done ? '[x]' : task.inProgress ? '[-]' : '[ ]';
    const meta = task.done ? { ...task.meta, conv: null } : task.meta;
    const block = [...formatTaskLines(checkbox, task.cleanBody, meta), ...task.details.map((d) => `  ${d}`)];

    if (task.done) {
      buckets.Done.push(...block);
    } else {
      const imp = normalizeImpact(meta.impact ?? meta.imp, 'P2');
      buckets[imp].push(...block);
    }
  }

  const out = [title, '', headings.Triage, '', '*(All triage items slotted into P0–P3 below!)*', '', '---', ''];

  for (const tier of ['P0', 'P1', 'P2', 'P3']) {
    out.push(headings[tier], '');
    if (buckets[tier].length > 0) {
      out.push(...buckets[tier], '');
    } else {
      out.push(`*(No ${tier} items)*`, '');
    }
  }

  out.push('---', '', headings.Done, '');
  if (buckets.Done.length > 0) {
    out.push(...buckets.Done);
  } else {
    out.push('*(No completed items yet)*');
  }

  return out;
}

/**
 * Rewrite TODO.md in standard format for tasks (open and done).
 * On full sweep (standardizeAll: true), coerces prose paragraphs and slots all items into
 * canonical Triage -> P0..P3 -> Done sections.
 */
export async function writeStandardizedTodo(parsed, { standardizeAll = true, triageOnly = false } = {}) {
  if (standardizeAll) {
    const proseRes = coerceProseParagraphs(parsed.lines);
    const effectiveParsed = proseRes.changed
      ? parseLinesToModel(parsed.filePath, parsed.exists, parsed.eol, proseRes.lines)
      : parsed;

    const canonicalLines = buildCanonicalDocument(effectiveParsed);
    const nextText = canonicalLines.join(effectiveParsed.eol) + effectiveParsed.eol;
    const prevText = parsed.lines.join(parsed.eol);
    const changed = nextText.trimEnd() !== prevText.trimEnd() || !parsed.exists;

    if (changed) {
      await fs.writeFile(parsed.filePath, nextText, 'utf8');
    }
    return { changed, filePath: parsed.filePath };
  }

  let newLines = [...parsed.lines];
  let changed = false;

  const sortedTasks = [...parsed.tasks].sort((a, b) => b.lineIndex - a.lineIndex);
  for (const task of sortedTasks) {
    const shouldWrite = triageOnly ? !task.standardized && task.inTriage : task._dirty;
    if (!shouldWrite) continue;

    const checkbox = task.done ? '[x]' : task.inProgress ? '[-]' : '[ ]';
    const meta = task.done ? { ...task.meta, conv: null } : task.meta;
    const headerLine = formatTaskHeader(checkbox, task.cleanBody);
    const annotationLine = formatTaskAnnotation(meta);
    if (newLines[task.lineIndex] !== headerLine) {
      newLines[task.lineIndex] = headerLine;
      changed = true;
    }
    if (task.metaLineIndex !== null && task.metaLineIndex !== undefined) {
      if (newLines[task.metaLineIndex] !== annotationLine) {
        newLines[task.metaLineIndex] = annotationLine;
        changed = true;
      }
    } else {
      newLines.splice(task.lineIndex + 1, 0, annotationLine);
      changed = true;
    }
  }

  if (changed || !parsed.exists) {
    await fs.writeFile(parsed.filePath, newLines.join(parsed.eol), 'utf8');
  }

  return { changed, filePath: parsed.filePath };
}
