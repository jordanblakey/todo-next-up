import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface TaskMeta {
  effort: 'XS' | 'S' | 'M' | 'L' | 'XL';
  time: string;
  fun: number;
  impact: 'P0' | 'P1' | 'P2' | 'P3';
  type?: string;
}

interface TaskItem {
  id: string;
  section: string;
  done: boolean;
  inProgress?: boolean;
  standardized: boolean;
  title: string;
  summary: string;
  cleanBody: string;
  meta: TaskMeta;
  details: string[];
  score: number;
}

interface BoardPayload {
  todoPath: string;
  exists: boolean;
  mtimeMs?: number;
  discoveredPaths?: string[];
  energy: 'low' | 'medium' | 'high';
  availableTime: '30m' | '2h' | '2h+';
  autoPoll: boolean;
  autoTriage: boolean;
  debugUnlocked?: boolean;
  unstandardizedCount: number;
  doneCount: number;
  totalOpen: number;
  canSpawnViaServer: boolean;
  top5: TaskItem[];
  allOpen: TaskItem[];
  doneTasks?: TaskItem[];
}

const ENERGY_CHIPS: { value: 'low' | 'medium' | 'high'; label: string; tip: string }[] = [
  { value: 'low', label: 'Low', tip: 'Low energy: prioritizes quick wins (XS/S) and higher-Joy tasks' },
  { value: 'medium', label: 'Med', tip: 'Medium energy: balances Impact, Joy, Energy, and Time fit' },
  { value: 'high', label: 'High', tip: 'High energy: prioritizes top Impact (P0/P1) and deeper M/L tasks' },
];

const TIME_CHIPS: { value: '30m' | '2h' | '2h+'; label: string; tip: string }[] = [
  { value: '30m', label: '30m', tip: '<= 30m available: boosts quick tasks (<= 30m) and demotes longer ones' },
  { value: '2h', label: '2h', tip: '<= 2h available: boosts tasks up to 2h and demotes longer ones' },
  { value: '2h+', label: '2h+', tip: '2h+ deep block: welcomes larger tasks without penalizing quick wins' },
];

const existingApp = (window as any).__TODO_NEXT_APP__ as App | undefined;
const app = existingApp || new App({ name: 'TODO.md Next', version: '1.0.0' }, {});
(window as any).__TODO_NEXT_APP__ = app;

let board: BoardPayload | null = (window as any).__TODO_NEXT_BOARD__ || null;
let showAll = false;
let expandedDetails = new Set<string>();
let busyTaskId: string | null = null;
let enteringTaskId: string | null = null;
let editingCell: { taskId: string; field: 'type' | 'fun' | 'impact' | 'effort' | 'time' } | null = null;
let editingTitleTaskId: string | null = null;
let editingTitleValue = '';
let noteTaskId: string | null = null;
let noteDraft = '';
let debugOpen = false;
let debugUnlocked = Boolean((window as any).__TODO_NEXT_DEBUG_UNLOCKED__ ?? board?.debugUnlocked);
let debugClickCount = 0;
let debugClickTimer: number | null = null;
let addModalOpen = false;
let addSubmitting = false;
let toastMsg: { text: string; kind: 'info' | 'ok' | 'err' } | null = null;
let toastTimer: number | null = null;

function showToast(text: string, kind: 'info' | 'ok' | 'err' = 'info') {
  toastMsg = { text, kind };
  render();
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastMsg = null;
    render();
  }, 3600);
}

function esc(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDisplayPath(fullPath: string, maxLen = 32): string {
  if (!fullPath || fullPath.length <= maxLen) return fullPath;
  const sep = fullPath.includes('\\') ? '\\' : '/';
  const parts = fullPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return `…${fullPath.slice(-(maxLen - 1))}`;
  const kept: string[] = [];
  let len = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = parts[i];
    const nextLen = len === 0 ? seg.length : len + 1 + seg.length;
    if (kept.length >= 2 && nextLen > maxLen - 2) break;
    kept.unshift(seg);
    len = nextLen;
  }
  return `…${sep}${kept.join(sep)}`;
}

function formatDetailHtml(raw: string): string {
  const cleaned = raw.replace(/^[-*]\s+/, '');
  return esc(cleaned)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

function formatTitleHtml(raw: string): string {
  return esc(raw).replace(/`([^`]+)`/g, '<code>$1</code>');
}

async function callTool(name: string, args: Record<string, unknown>) {
  const res = await app.callServerTool({ name, arguments: args });
  return res;
}

async function refreshBoard(extra: Record<string, unknown> = {}) {
  const res = await callTool('open_next_up', {
    todoPath: board?.todoPath,
    energy: board?.energy,
    availableTime: board?.availableTime,
    ...extra,
  });
  if (res.structuredContent) {
    board = res.structuredContent as unknown as BoardPayload;
    if (typeof board.debugUnlocked === 'boolean') {
      debugUnlocked = board.debugUnlocked;
      (window as any).__TODO_NEXT_DEBUG_UNLOCKED__ = debugUnlocked;
    }
    render();
  }
}

async function handleRebuildAndReload() {
  try {
    debugOpen = false;
    showToast('Rebuilding UI...', 'info');
    const res = await callTool('debug_rebuild_ui', {});
    const sc = res.structuredContent as any;
    if (sc?.css) {
      const styleEl = document.querySelector('style');
      if (styleEl) styleEl.textContent = sc.css;
    }
    if (sc?.js) {
      (window as any).__TODO_NEXT_BOARD__ = board;
      const prevSeq = Number((window as any).__TODO_NEXT_HOT_SEQ__ || 0);
      document.querySelectorAll('script[data-hot]').forEach((s) => s.remove());
      const s = document.createElement('script');
      s.type = 'module';
      s.dataset.hot = '1';
      s.textContent = sc.js;
      document.body.appendChild(s);
      // Give module script a tick to execute; if CSP blocked it, fall back cleanly
      await new Promise((r) => window.setTimeout(r, 60));
      if (Number((window as any).__TODO_NEXT_HOT_SEQ__ || 0) > prevSeq) {
        return;
      }
    }
    await refreshBoard();
    showToast(`Rebuilt dist/app.html (${sc?.bytes ?? '?'}B) — reopen tab for JS changes`, 'ok');
  } catch (err: any) {
    showToast(`UI rebuild failed: ${err?.message || err}`, 'err');
  }
}

async function animateCardOut(triggerEl: HTMLElement, className: 'card-leaving' | 'card-reopening') {
  const cardEl = triggerEl.closest('.card') as HTMLElement | null;
  if (cardEl) {
    cardEl.style.maxHeight = `${cardEl.offsetHeight}px`;
    void cardEl.offsetHeight;
    await new Promise<void>((r) => window.requestAnimationFrame(() => {
      cardEl.classList.add(className);
      r();
    }));
  }
  await new Promise((r) => window.setTimeout(r, 400));
}

async function handleReopenTask(taskId: string, triggerEl: HTMLElement) {
  if (busyTaskId !== null) return;
  try {
    busyTaskId = taskId;
    const [res] = await Promise.all([
      callTool('update_todo_meta', {
        todoPath: board?.todoPath,
        energy: board?.energy,
        availableTime: board?.availableTime,
        taskId,
        done: false,
      }),
      animateCardOut(triggerEl, 'card-reopening'),
    ]);

    if (res.structuredContent) {
      board = res.structuredContent as unknown as BoardPayload;
      enteringTaskId = taskId;
    }
  } catch (err: any) {
    showToast(`Reopen failed: ${err?.message || err}`, 'err');
  } finally {
    busyTaskId = null;
    render();
    if (enteringTaskId === taskId) {
      const enteredEl = document.querySelector(`.card-entering[data-task-id="${CSS.escape(taskId)}"]`) as HTMLElement | null;
      if (enteredEl) {
        const targetH = enteredEl.scrollHeight + 26;
        window.requestAnimationFrame(() => {
          enteredEl.style.maxHeight = `${targetH}px`;
          enteredEl.classList.add('card-entering-active');
        });
        window.setTimeout(() => {
          enteredEl.classList.remove('card-entering', 'card-entering-active');
          enteredEl.style.maxHeight = '';
          if (enteringTaskId === taskId) enteringTaskId = null;
        }, 380);
      } else {
        enteringTaskId = null;
      }
    }
  }
}

async function handleCompleteTask(taskId: string, triggerEl: HTMLElement) {
  if (busyTaskId !== null) return;
  try {
    busyTaskId = taskId;
    launchConfetti(triggerEl);

    const [res] = await Promise.all([
      callTool('update_todo_meta', {
        todoPath: board?.todoPath,
        energy: board?.energy,
        availableTime: board?.availableTime,
        taskId,
        done: true,
      }),
      animateCardOut(triggerEl, 'card-leaving'),
    ]);

    if (res.structuredContent) {
      board = res.structuredContent as unknown as BoardPayload;
      if (noteTaskId === taskId) {
        noteTaskId = null;
        noteDraft = '';
      }
    }
  } catch (err: any) {
    showToast(`Update failed: ${err?.message || err}`, 'err');
  } finally {
    busyTaskId = null;
    render();
  }
}

async function handleUpdateMeta(taskId: string, patch: Record<string, unknown>) {
  if (busyTaskId !== null) return;
  try {
    busyTaskId = taskId;
    render();
    const res = await callTool('update_todo_meta', {
      todoPath: board?.todoPath,
      energy: board?.energy,
      availableTime: board?.availableTime,
      taskId,
      ...patch,
    });
    if (res.structuredContent) {
      board = res.structuredContent as unknown as BoardPayload;
      if (noteTaskId === taskId) {
        noteTaskId = null;
        noteDraft = '';
      }
    }
  } catch (err: any) {
    showToast(`Update failed: ${err?.message || err}`, 'err');
  } finally {
    busyTaskId = null;
    render();
  }
}

function buildTaskPrompt(task: TaskItem, todoPath: string, note?: string): string {
  const lines = [
    `Work on the following prioritized TODO item from \`${todoPath}\`:`,
    '',
    `**Task:** ${task.title}`,
    `**Section:** ${task.section}`,
    `**Priority Metadata:** Type \`${task.meta.type || 'feature'}\` | Joy \`${task.meta.fun}/5\` | Impact \`${task.meta.impact || 'P2'}\` | Energy \`${task.meta.effort}\` | Est. Time \`${task.meta.time}\``,
  ];
  if (task.details && task.details.length > 0) {
    lines.push('', '**Details / Subtasks:**');
    for (const d of task.details) {
      lines.push(`- ${d.replace(/^[-*]\s+/, '')}`);
    }
  }
  const trimmedNote = (note || '').trim();
  if (trimmedNote) {
    lines.push('', `**Note:** ${trimmedNote}`);
  }
  lines.push(
    '',
    'When finished, mark the task `[x]` in `TODO.md` and summarize what was implemented and verified.',
  );
  return lines.join('\n');
}

function launchConfetti(originEl: HTMLElement) {
  const rect = originEl.getBoundingClientRect();
  const originX = rect.left + rect.width / 2;
  const originY = rect.top + rect.height / 2;

  const canvas = document.createElement('canvas');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.max(1, Math.floor(w * dpr));
  canvas.height = Math.max(1, Math.floor(h * dpr));
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999;';
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }
  ctx.scale(dpr, dpr);

  const colors = ['#22d3ee', '#fb7185', '#facc15', '#4ade80', '#a78bfa', '#f97316'];
  const pieces = Array.from({ length: 28 }, (_, i) => {
    const angle = -Math.PI * 0.9 + (Math.PI * 0.8 * i) / 27 + (Math.random() - 0.5) * 0.35;
    const speed = 150 + Math.random() * 210;
    return {
      x: originX + (Math.random() - 0.5) * 14,
      y: originY + (Math.random() - 0.5) * 6,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 40,
      size: 4 + Math.random() * 4,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 12,
      color: colors[i % colors.length],
    };
  });

  const durationMs = 780;
  let start = 0;
  let last = 0;

  const tick = (now: number) => {
    if (!start) {
      start = now;
      last = now;
    }
    const elapsed = now - start;
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;

    ctx.clearRect(0, 0, w, h);
    const alpha = Math.max(0, 1 - Math.pow(elapsed / durationMs, 1.8));
    ctx.globalAlpha = alpha;

    for (const p of pieces) {
      p.vy += 520 * dt;
      p.vx *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vrot * dt;

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size * 0.5, -p.size * 0.3, p.size, p.size * 0.6);
      ctx.restore();
    }

    if (elapsed < durationMs) {
      requestAnimationFrame(tick);
    } else {
      canvas.remove();
    }
  };

  requestAnimationFrame(tick);
}

async function handleDiveIn(task: TaskItem, note?: string) {
  const caps = app.getHostCapabilities();
  if (!caps?.message) {
    showToast('Chat messaging is not available in this view.', 'err');
    return;
  }
  try {
    busyTaskId = task.id;
    render();
    const updRes = await callTool('update_todo_meta', {
      todoPath: board?.todoPath,
      energy: board?.energy,
      availableTime: board?.availableTime,
      taskId: task.id,
      inProgress: true,
    });
    if (updRes.structuredContent) {
      board = updRes.structuredContent as unknown as BoardPayload;
    }
    const trimmedNote = (note || '').trim();
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: buildTaskPrompt(task, board?.todoPath || 'TODO.md', trimmedNote) }],
    });
    if (noteTaskId === task.id) {
      noteTaskId = null;
      noteDraft = '';
    }
    showToast(
      trimmedNote ? `Marked in progress & sent "${task.title}" with note` : `Marked in progress & sent "${task.title}"`,
      'ok',
    );
  } catch (err: any) {
    showToast(`Send failed: ${err?.message || err}`, 'err');
  } finally {
    busyTaskId = null;
    render();
  }
}

const TYPE_ICON_PATHS: Record<string, string> = {
  bug: '<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  feature: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 17v4M17 19h4"/>',
  polish: '<path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l2.5 2.5M16.5 16.5L19 19M5 19l2.5-2.5M16.5 7.5L19 5"/>',
  refactor: '<path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  chore: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  docs: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8M16 13H8M16 17H8"/>',
  planning: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  research: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
};

const CHIP_ICONS = {
  joy: '<svg class="chip-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>',
  impact: '<svg class="chip-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>',
  energy: '<svg class="chip-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  time: '<svg class="chip-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  plane: '<svg class="chip-icon" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/></svg>',
  chevronDown: '<svg class="chip-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
  chevronUp: '<svg class="chip-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>',
};

function typeIcon(type: string): string {
  const paths = TYPE_ICON_PATHS[type] || TYPE_ICON_PATHS.feature;
  return `<svg class="type-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

function renderDimPicker(task: TaskItem) {
  if (!editingCell || editingCell.taskId !== task.id) return '';
  const { field } = editingCell;
  let options: { val: string; label: string; cls?: string }[] = [];

  if (field === 'type') {
    const types = ['bug', 'feature', 'polish', 'refactor', 'chore', 'docs', 'planning', 'research'];
    options = types.map((t) => ({
      val: t,
      label: `${typeIcon(t)}<span>${t}</span>`,
      cls: task.meta.type === t ? 'dim-opt-active' : '',
    }));
  } else if (field === 'fun') {
    options = [1, 2, 3, 4, 5].map((n) => {
      const tier = n >= 5 ? 'p0' : n === 4 ? 'p1' : n === 3 ? 'p2' : 'p3';
      return {
        val: String(n),
        label: `${n}/5`,
        cls: `chip-tier-${tier} ${Number(task.meta.fun) === n ? 'dim-opt-active' : ''}`,
      };
    });
  } else if (field === 'impact') {
    options = ['P0', 'P1', 'P2', 'P3'].map((p) => ({
      val: p,
      label: p,
      cls: `chip-tier-${p.toLowerCase()} ${task.meta.impact === p ? 'dim-opt-active' : ''}`,
    }));
  } else if (field === 'effort') {
    options = ['XS', 'S', 'M', 'L', 'XL'].map((e) => ({
      val: e,
      label: e,
      cls: task.meta.effort === e ? 'dim-opt-active' : '',
    }));
  } else if (field === 'time') {
    options = ['15m', '30m', '1h', '2h', '4h', '1d', '3d'].map((t) => ({
      val: t,
      label: t,
      cls: task.meta.time === t ? 'dim-opt-active' : '',
    }));
  }

  const pickerIcon =
    field === 'fun'
      ? `<span class="dim-picker-label" title="Joy">${CHIP_ICONS.joy}</span>`
      : field === 'impact'
        ? `<span class="dim-picker-label" title="Impact">${CHIP_ICONS.impact}</span>`
        : field === 'effort'
          ? `<span class="dim-picker-label" title="Energy">${CHIP_ICONS.energy}</span>`
          : field === 'time'
            ? `<span class="dim-picker-label" title="Time">${CHIP_ICONS.time}</span>`
            : '';

  return `<div class="dim-picker">
    ${pickerIcon}
    ${options
      .map(
        (o) =>
          `<button class="dim-opt ${o.cls || ''}" data-action="pick-dim" data-id="${esc(task.id)}" data-field="${field}" data-val="${esc(o.val)}">${o.label}</button>`,
      )
      .join('')}
  </div>`;
}

function renderTaskCard(task: TaskItem, isPrimary = false, rank?: number) {
  const isBusy = busyTaskId === task.id;
  const isExpanded = expandedDetails.has(task.id);
  const canMsg = Boolean(app.getHostCapabilities()?.message);

  const impact = task.meta.impact || 'P2';
  const type = task.meta.type || 'feature';
  const joy = Number(task.meta.fun) || 3;
  const joyTier = joy >= 5 ? 'p0' : joy === 4 ? 'p1' : joy === 3 ? 'p2' : 'p3';
  const scoreTip = `Score: ${task.score} — ranked by Impact, Joy, Energy & Time fit`;

  return `
    <article class="card ${task.done ? 'card-done' : ''} ${task.inProgress ? 'card-in-progress' : ''} ${task.id === enteringTaskId ? 'card-entering' : ''}" data-task-id="${esc(task.id)}">
      <div class="card-title-row">
        <button class="type-label type-btn" data-action="edit-dim" data-id="${esc(task.id)}" data-field="type" title="Type: ${esc(type)} (click to change)" ${isBusy ? 'disabled' : ''}>${typeIcon(type)}</button>
        ${editingTitleTaskId === task.id
      ? `<input id="edit-title-input" class="card-title-input" data-id="${esc(task.id)}" type="text" value="${esc(editingTitleValue)}" />`
      : `<h3 class="card-title" data-action="edit-title" data-id="${esc(task.id)}" title="Double-click to edit title">${formatTitleHtml(task.title)}</h3>`
    }
      </div>

      ${task.details.length > 0
      ? `<div class="accordion ${isExpanded ? 'accordion-open' : ''}" data-action="toggle-details" data-id="${esc(task.id)}" title="${isExpanded ? 'Click to collapse details' : 'Click to expand details'}">
          <div class="accordion-trigger">
            ${isExpanded
        ? `<span class="accordion-label">Details (${task.details.length})</span><span class="summary-more">${CHIP_ICONS.chevronUp}</span>`
        : `<span class="card-summary">${esc(task.summary)}</span><span class="summary-more">${task.details.length > 1 ? `+${task.details.length - 1} more` : ''}${CHIP_ICONS.chevronDown}</span>`
      }
          </div>
          ${isExpanded
        ? `<ul class="details-list">${task.details.map((d) => `<li>${formatDetailHtml(d)}</li>`).join('')}</ul>`
        : ''
      }
         </div>`
      : task.summary
        ? `<div class="card-summary">${esc(task.summary)}</div>`
        : ''
    }

      <div class="chips-row">
        <button class="chip chip-btn chip-tier-${joyTier}" data-action="edit-dim" data-id="${esc(task.id)}" data-field="fun" title="Joy: ${joy}/5 (click to adjust)" ${isBusy ? 'disabled' : ''}>${CHIP_ICONS.joy}<strong>${joy}/5</strong></button>
        <button class="chip chip-btn chip-tier-${esc(impact.toLowerCase())}" data-action="edit-dim" data-id="${esc(task.id)}" data-field="impact" title="Impact: ${esc(impact)} (click to adjust)" ${isBusy ? 'disabled' : ''}>${CHIP_ICONS.impact}<strong>${esc(impact)}</strong></button>
        <button class="chip chip-btn chip-energy" data-action="edit-dim" data-id="${esc(task.id)}" data-field="effort" title="Energy: ${esc(task.meta.effort)} (click to adjust)" ${isBusy ? 'disabled' : ''}>${CHIP_ICONS.energy}<strong>${esc(task.meta.effort)}</strong></button>
        <button class="chip chip-btn chip-time" data-action="edit-dim" data-id="${esc(task.id)}" data-field="time" title="Time: ${esc(task.meta.time)} (click to adjust)" ${isBusy ? 'disabled' : ''}>${CHIP_ICONS.time}<strong>${esc(task.meta.time)}</strong></button>
      </div>
      ${renderDimPicker(task)}

      <div class="card-footer">
        ${!task.done && noteTaskId === task.id
      ? `<div class="send-note-inline">
          <input id="send-note-input" class="send-note-input" data-id="${esc(task.id)}" type="text" placeholder="add a note (optional)" value="${esc(noteDraft)}" ${isBusy ? 'disabled' : ''} />
          <button class="btn-primary btn-with-icon" data-action="dive-in" data-id="${esc(task.id)}" title="Send task prompt with optional note" ${isBusy ? 'disabled' : ''}>
              ${CHIP_ICONS.plane}${isBusy ? 'Sending...' : task.inProgress ? 'Continue' : 'Start'}
             </button>
         </div>`
      : `<div class="footer-meta">
          ${task.inProgress && !task.done ? `<span class="in-progress-badge" title="Currently in progress ([-]) in TODO.md"><span class="in-progress-dot" aria-hidden="true"></span>In Progress</span>` : ''}
          ${!task.done && !task.inProgress && rank !== undefined
        ? `<span class="rank-meta ${rank === 1 ? 'rank-best' : ''}" title="${esc(scoreTip)}">${rank === 1 ? 'Best match · ' : ''}${task.score} pts</span>`
        : ''
      }
        </div>
        <div class="footer-actions">
          ${task.done
        ? `<button class="btn-secondary" data-action="reopen-task" data-id="${esc(task.id)}" title="Reopen this task ([ ]) in TODO.md" ${isBusy ? 'disabled' : ''}>
                ↺ Reopen
               </button>`
        : `<button class="btn-ghost" data-action="toggle-done" data-id="${esc(task.id)}" title="Mark this task complete ([x]) in TODO.md and move it to Done" ${isBusy ? 'disabled' : ''}>
                ✓ Mark Done
               </button>
               ${canMsg
          ? `<button class="${isPrimary ? 'btn-primary' : 'btn-outline-primary'} btn-with-icon" data-action="toggle-note" data-id="${esc(task.id)}" title="Add an optional note before sending to chat" ${isBusy ? 'disabled' : ''}>
                     ${CHIP_ICONS.plane}${isBusy ? 'Sending...' : task.inProgress ? 'Continue' : 'Start'}
                    </button>`
          : `<button class="btn-secondary" data-action="copy-prompt" data-id="${esc(task.id)}" title="Copy the formatted task prompt to your clipboard">
                     Copy Prompt
                    </button>`
        }`
      }
        </div>`
    }
      </div>
    </article>
  `;
}

const HEADER_LOGO = `<svg class="header-logo" viewBox="0 0 128 128" width="24" height="24" fill="none" aria-hidden="true">
  <rect x="8" y="8" width="112" height="112" rx="26" fill="#1E293B" stroke="#334155" stroke-width="5"/>
  <rect x="24" y="28" width="22" height="22" rx="6" fill="#10B981"/>
  <path d="M29.5 39.5L33.5 43.5L41 35" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  <rect x="56" y="34" width="46" height="10" rx="5" fill="#E2E8F0"/>
  <rect x="24" y="62" width="22" height="22" rx="6" fill="#1E293B" stroke="#38BDF8" stroke-width="4"/>
  <rect x="56" y="68" width="20" height="10" rx="5" fill="#94A3B8"/>
  <circle cx="90" cy="88" r="30" fill="#2563EB" stroke="#0F172A" stroke-width="5"/>
  <path d="M81 73L105 88L81 103V73Z" fill="#FFFFFF"/>
</svg>`;

function renderAddModal() {
  if (!addModalOpen) return '';
  return `
    <div id="add-modal-backdrop" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="add-modal-title">
      <div class="modal-card">
        <div class="modal-header">
          <h2 id="add-modal-title" class="modal-title">Add New Todo</h2>
          <button id="add-modal-close" type="button" class="btn-ghost btn-sm" title="Close">✕</button>
        </div>
        <form id="add-todo-form" class="modal-form">
          <label class="modal-field">
            <input id="add-title" class="modal-input" type="text" placeholder="Bang out a quick todo idea..." required ${addSubmitting ? 'disabled' : ''} />
            <span class="stats">Press Enter to add — Type, Joy, Impact, Energy &amp; Time are auto-estimated.</span>
          </label>
          <div class="modal-footer">
            <button id="add-modal-cancel" type="button" class="btn-ghost" ${addSubmitting ? 'disabled' : ''}>Cancel</button>
            <button id="add-modal-submit" type="submit" class="btn-primary" ${addSubmitting ? 'disabled' : ''}>${addSubmitting ? 'Adding...' : 'Add Todo'}</button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  if (!board) {
    root.innerHTML = `<div class="empty-state">Loading TODO.md...</div>`;
    return;
  }

  const doneTasks = board.doneTasks || [];
  const inProgressTasks = board.allOpen.filter((t) => Boolean(t.inProgress) && !t.done);
  const recommendedPool = board.allOpen.filter((t) => !t.inProgress && !t.done);
  const REC_LIMIT = 4;
  const visibleRecommended = showAll ? recommendedPool : recommendedPool.slice(0, REC_LIMIT);
  const extraOpen = Math.max(0, recommendedPool.length - REC_LIMIT);
  const hasMore = extraOpen > 0 || doneTasks.length > 0;
  const moreParts = [
    extraOpen > 0 ? `${extraOpen} open` : '',
    doneTasks.length > 0 ? `${doneTasks.length} done` : '',
  ].filter(Boolean);

  root.innerHTML = `
    <header class="header">
      <div class="header-row">
        <div id="header-brand" class="header-title-wrap">
          ${HEADER_LOGO}
          <h1 class="title">TODO.md Next</h1>
          <span class="stats">${board.totalOpen} open · ${board.doneCount} done</span>
        </div>
        ${debugUnlocked
      ? `<div class="header-controls">
            <div class="debug-wrap">
              <button id="debug-toggle" class="btn-ghost btn-sm" title="Debug & UI Rebuild">Debug ▾</button>
              ${debugOpen
        ? `<div class="debug-menu">
                      <button id="debug-rebuild-btn" class="debug-item" title="Re-bundle dist/app.html and hot-swap CSS in place">⚡ Rebuild & Reload UI</button>
                      <div class="debug-info">
                        <div>Server spawn: <strong>${board.canSpawnViaServer ? 'yes' : 'no'}</strong></div>
                        <div>Message cap: <strong>${app.getHostCapabilities()?.message ? 'yes' : 'no'}</strong></div>
                        <div>Poll: <strong>${esc(lastPollInfo)}</strong></div>
                      </div>
                    </div>`
        : ''
      }
            </div>
          </div>`
      : ''
    }
      </div>

      <div class="subtitle" title="Active TODO.md datastore: ${esc(board.todoPath)}">
        ${board.discoveredPaths && board.discoveredPaths.length > 1
      ? `<select id="path-select" title="${esc(board.todoPath)} — switch between discovered TODO.md files in ~/Projects">
              ${board.discoveredPaths
        .map((p) => `<option value="${esc(p)}" title="${esc(p)}" ${p === board!.todoPath ? 'selected' : ''}>${esc(formatDisplayPath(p))}</option>`)
        .join('')}
             </select>`
      : `<code title="${esc(board.todoPath)}">${esc(formatDisplayPath(board.todoPath))}</code>`
    }
        <button id="open-file-btn" class="btn-secondary btn-icon-sq" style="display:inline-flex;align-items:center;justify-content:center;align-self:stretch;padding:0 8px;" title="Open ${esc(board.todoPath)} in your editor for direct editing" aria-label="Open TODO.md for direct editing"><svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5H13.5V6.5"/><path d="M7 9L13.5 2.5"/><path d="M12.5 9.5V12.5C12.5 13.05 12.05 13.5 11.5 13.5H3.5C2.95 13.5 2.5 13.05 2.5 12.5V4.5C2.5 3.95 2.95 3.5 3.5 3.5H6.5"/></svg></button>
      </div>

      <button id="add-todo-btn" class="btn-secondary show-more-btn" title="Add a new todo item to TODO.md">+ Add Todo</button>

      <div class="filter-bar">
        <div class="filter-group">
          <span class="filter-label" title="Energy: filter & rank recommendations by your current energy level">${CHIP_ICONS.energy}</span>
          <div class="filter-chips">
            ${ENERGY_CHIPS.map(
      (c) => `<button class="filter-chip ${board!.energy === c.value ? 'filter-chip-active' : ''}" data-energy="${c.value}" title="${esc(c.tip)}">${c.label}</button>`,
    ).join('')}
          </div>
        </div>
        <div class="filter-group">
          <span class="filter-label" title="Time: filter & rank recommendations by how much time you have available">${CHIP_ICONS.time}</span>
          <div class="filter-chips">
            ${TIME_CHIPS.map(
      (c) => `<button class="filter-chip ${board!.availableTime === c.value ? 'filter-chip-active' : ''}" data-time="${c.value}" title="${esc(c.tip)}">${c.label}</button>`,
    ).join('')}
          </div>
        </div>
      </div>
    </header>

    <main class="list">
      ${inProgressTasks.length === 0 && recommendedPool.length === 0
      ? `<div class="empty-state">No open tasks in TODO.md!</div>`
      : `${inProgressTasks.length > 0
        ? `<div class="done-divider" title="Tasks currently marked [-] in TODO.md"><span>In Progress</span></div>
           ${inProgressTasks.map((t) => renderTaskCard(t, true)).join('')}`
        : ''
      }
         ${recommendedPool.length > 0
        ? `<div class="done-divider" title="Tasks ranked by Impact, Joy, Energy, and Time fit"><span>Recommended</span></div>
           ${showAll && extraOpen > 0
          ? `${visibleRecommended.slice(0, REC_LIMIT).map((t, idx) => renderTaskCard(t, false, idx + 1)).join('')}
             <button class="divider-toggle-btn divider-toggle-expanded" data-action="toggle-show-all" title="Collapse back to recommended tasks">
               <span class="divider-toggle-pill">Show Less ${CHIP_ICONS.chevronUp}</span>
             </button>
             ${visibleRecommended.slice(REC_LIMIT).map((t, idx) => renderTaskCard(t, false, idx + REC_LIMIT + 1)).join('')}`
          : visibleRecommended.map((t, idx) => renderTaskCard(t, false, idx + 1)).join('')
        }`
        : ''
      }`
    }
      ${showAll && doneTasks.length > 0
      ? `<div class="done-divider"><span>Done (${doneTasks.length})</span></div>
         ${doneTasks.map((t) => renderTaskCard(t)).join('')}`
      : ''
    }
      ${hasMore
      ? `<button id="show-more-btn" class="divider-toggle-btn ${showAll ? 'divider-toggle-expanded' : ''}" data-action="toggle-show-all" title="${showAll ? 'Collapse back to recommended tasks' : 'Expand to see remaining open tasks and completed items'}">
            <span class="divider-toggle-pill">${showAll ? `Show Less ${CHIP_ICONS.chevronUp}` : `Show All (${moreParts.join(' · ')}) ${CHIP_ICONS.chevronDown}`}</span>
           </button>`
      : ''
    }
    </main>
    ${toastMsg ? `<div class="toast toast-${toastMsg.kind}" role="status" aria-live="polite">${esc(toastMsg.text)}</div>` : ''}
    ${renderAddModal()}
  `;

  // Wire header controls
  document.getElementById('path-select')?.addEventListener('change', (e) => {
    const todoPath = (e.target as HTMLSelectElement).value;
    refreshBoard({ todoPath });
  });
  root.querySelectorAll('[data-energy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const energy = (btn as HTMLElement).dataset.energy;
      refreshBoard({ energy });
    });
  });
  root.querySelectorAll('[data-time]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const availableTime = (btn as HTMLElement).dataset.time;
      refreshBoard({ availableTime });
    });
  });
  document.getElementById('open-file-btn')?.addEventListener('click', async () => {
    if (!board?.todoPath) return;
    try {
      await callTool('open_todo_file', { todoPath: board.todoPath });
      showToast('Opened TODO.md for editing', 'ok');
    } catch (err: any) {
      showToast(`Open failed: ${err?.message || err}`, 'err');
    }
  });
  root.querySelectorAll('[data-action="toggle-show-all"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      showAll = !showAll;
      render();
    });
  });
  document.getElementById('header-brand')?.addEventListener('click', () => {
    debugClickCount += 1;
    if (debugClickTimer) window.clearTimeout(debugClickTimer);
    debugClickTimer = window.setTimeout(() => {
      debugClickCount = 0;
    }, 2000);
    if (debugClickCount >= 5) {
      debugClickCount = 0;
      debugUnlocked = !debugUnlocked;
      debugOpen = debugUnlocked;
      (window as any).__TODO_NEXT_DEBUG_UNLOCKED__ = debugUnlocked;
      render();
      void callTool('set_debug_unlocked', { enabled: debugUnlocked }).catch(() => {});
    }
  });
  document.getElementById('debug-toggle')?.addEventListener('click', () => {
    debugOpen = !debugOpen;
    render();
  });
  document.getElementById('debug-rebuild-btn')?.addEventListener('click', handleRebuildAndReload);

  document.getElementById('add-todo-btn')?.addEventListener('click', () => {
    debugOpen = false;
    addModalOpen = true;
    render();
    (document.getElementById('add-title') as HTMLInputElement | null)?.focus();
  });

  if (addModalOpen) {
    const closeAddModal = () => {
      if (addSubmitting) return;
      addModalOpen = false;
      render();
    };
    document.getElementById('add-modal-close')?.addEventListener('click', closeAddModal);
    document.getElementById('add-modal-cancel')?.addEventListener('click', closeAddModal);
    document.getElementById('add-modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeAddModal();
    });
    document.getElementById('add-todo-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (addSubmitting) return;
      const titleInput = document.getElementById('add-title') as HTMLInputElement | null;
      const title = (titleInput?.value || '').trim();
      if (!title) {
        titleInput?.focus();
        return;
      }
      addSubmitting = true;
      const submitBtn = document.getElementById('add-modal-submit') as HTMLButtonElement | null;
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Adding...';
      }
      try {
        const res = await callTool('add_todo', {
          todoPath: board?.todoPath,
          energy: board?.energy,
          availableTime: board?.availableTime,
          title,
        });
        if (res.structuredContent) {
          board = res.structuredContent as unknown as BoardPayload;
        }
        addModalOpen = false;
        showToast(`Added "${title}"`, 'ok');
      } catch (err: any) {
        showToast(`Add failed: ${err?.message || err}`, 'err');
      } finally {
        addSubmitting = false;
        render();
      }
    });
  }

  const editTitleInput = document.getElementById('edit-title-input') as HTMLInputElement | null;
  if (editTitleInput) {
    const taskId = editTitleInput.dataset.id || '';
    let settled = false;
    const commitTitle = async () => {
      if (settled) return;
      settled = true;
      const nextTitle = editTitleInput.value.trim();
      const origTask = board?.allOpen.find((t) => t.id === taskId) || board?.doneTasks?.find((t) => t.id === taskId);
      editingTitleTaskId = null;
      if (!nextTitle || (origTask && nextTitle === origTask.title)) {
        render();
        return;
      }
      await handleUpdateMeta(taskId, { title: nextTitle });
    };
    editTitleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void commitTitle();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        settled = true;
        editingTitleTaskId = null;
        render();
      }
    });
    editTitleInput.addEventListener('blur', () => {
      void commitTitle();
    });
  }

  const sendNoteInput = document.getElementById('send-note-input') as HTMLInputElement | null;
  if (sendNoteInput) {
    const taskId = sendNoteInput.dataset.id || '';
    const sendBtn = sendNoteInput.parentElement?.querySelector('[data-action="dive-in"]') as HTMLElement | null;
    let submittingFromBtn = false;
    sendBtn?.addEventListener('pointerdown', () => {
      submittingFromBtn = true;
    });
    sendNoteInput.addEventListener('input', () => {
      noteDraft = sendNoteInput.value;
    });
    sendNoteInput.addEventListener('blur', (e) => {
      if (submittingFromBtn || (sendBtn && e.relatedTarget === sendBtn)) {
        submittingFromBtn = false;
        return;
      }
      if (busyTaskId !== null) return;
      if (noteTaskId === taskId) {
        noteTaskId = null;
        noteDraft = '';
        render();
      }
    });
    sendNoteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const task = board?.allOpen.find((t) => t.id === taskId);
        if (!task) return;
        void handleDiveIn(task, sendNoteInput.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        noteTaskId = null;
        noteDraft = '';
        render();
      }
    });
  }

  // Wire task actions
  root.querySelectorAll('[data-action]').forEach((el) => {
    const action = (el as HTMLElement).dataset.action;
    const id = (el as HTMLElement).dataset.id || '';

    if (el.tagName === 'SELECT') {
      el.addEventListener('change', () => {
        const val = (el as HTMLSelectElement).value;
        if (action === 'set-effort') handleUpdateMeta(id, { effort: val });
        if (action === 'set-time') handleUpdateMeta(id, { time: val });
      });
      return;
    }

    if (action === 'edit-title') {
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if (busyTaskId !== null) return;
        const task = board?.allOpen.find((t) => t.id === id) || board?.doneTasks?.find((t) => t.id === id);
        if (!task) return;
        editingTitleTaskId = id;
        editingTitleValue = task.title;
        render();
        const inp = document.getElementById('edit-title-input') as HTMLInputElement | null;
        if (inp) {
          inp.focus();
          inp.select();
        }
      });
      return;
    }

    el.addEventListener('click', async () => {
      if (action === 'toggle-show-all') {
        return;
      }
      const task = board?.allOpen.find((t) => t.id === id) || board?.doneTasks?.find((t) => t.id === id);
      if (action === 'toggle-details') {
        if (expandedDetails.has(id)) expandedDetails.delete(id);
        else expandedDetails.add(id);
        render();
      } else if (action === 'edit-dim') {
        const field = (el as HTMLElement).dataset.field as 'type' | 'fun' | 'impact' | 'effort' | 'time';
        if (editingCell && editingCell.taskId === id && editingCell.field === field) {
          editingCell = null;
        } else {
          editingCell = { taskId: id, field };
        }
        render();
      } else if (action === 'pick-dim') {
        const field = (el as HTMLElement).dataset.field as string;
        const rawVal = (el as HTMLElement).dataset.val || '';
        const val = field === 'fun' ? Number(rawVal) : rawVal;
        editingCell = null;
        handleUpdateMeta(id, { [field]: val });
      } else if (action === 'set-fun') {
        const val = Number((el as HTMLElement).dataset.val);
        handleUpdateMeta(id, { fun: val });
      } else if (action === 'set-imp') {
        const val = Number((el as HTMLElement).dataset.val);
        handleUpdateMeta(id, { imp: val });
      } else if (action === 'toggle-done') {
        handleCompleteTask(id, el as HTMLElement);
      } else if (action === 'reopen-task') {
        handleReopenTask(id, el as HTMLElement);
      } else if (action === 'toggle-note') {
        if (noteTaskId === id) {
          noteTaskId = null;
          noteDraft = '';
          render();
        } else {
          noteTaskId = id;
          noteDraft = '';
          render();
          (document.getElementById('send-note-input') as HTMLInputElement | null)?.focus();
        }
      } else if (action === 'copy-prompt' && task) {
        const trimmedNote = noteTaskId === task.id ? noteDraft.trim() : '';
        const lines = [
          `Work on the following prioritized TODO item from \`${board?.todoPath}\`:`,
          '',
          `**Task:** ${task.title}`,
          `**Section:** ${task.section}`,
          `**Priority Metadata:** Type \`${task.meta.type || 'feature'}\` | Joy \`${task.meta.fun}/5\` | Impact \`${task.meta.impact || 'P2'}\` | Energy \`${task.meta.effort}\` | Est. Time \`${task.meta.time}\``,
          ...(task.details.length > 0 ? ['', '**Details:**', ...task.details.map((d) => `- ${d.replace(/^[-*]\s+/, '')}`)] : []),
          ...(trimmedNote ? ['', `**Note:** ${trimmedNote}`] : []),
        ];
        const text = lines.join('\n');
        try {
          await navigator.clipboard.writeText(text);
          if (noteTaskId === task.id) {
            noteTaskId = null;
            noteDraft = '';
          }
          showToast(trimmedNote ? 'Copied task prompt with note!' : 'Copied task prompt for New Conversation!', 'ok');
        } catch {
          try {
            await callTool('copy_to_clipboard', { text });
            if (noteTaskId === task.id) {
              noteTaskId = null;
              noteDraft = '';
            }
            showToast(trimmedNote ? 'Copied task prompt with note!' : 'Copied task prompt for New Conversation!', 'ok');
          } catch {
            showToast('Could not access clipboard.', 'err');
          }
        }
      } else if (action === 'dive-in' && task) {
        handleDiveIn(task, noteTaskId === task.id ? noteDraft : undefined);
      }
    });
  });
}

// Register handlers BEFORE connect()
app.ontoolinput = () => {
  render();
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    const sc = result.structuredContent as any;
    if (sc.board) {
      board = sc.board as BoardPayload;
    } else if (Array.isArray(sc.top5)) {
      board = sc as BoardPayload;
    }
    if (board && typeof board.debugUnlocked === 'boolean') {
      debugUnlocked = board.debugUnlocked;
      (window as any).__TODO_NEXT_DEBUG_UNLOCKED__ = debugUnlocked;
    }
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

let pollingInFlight = false;
let lastPollInfo = 'not yet';

async function runPollOnce() {
  if (!board?.todoPath) {
    lastPollInfo = 'skipped (no todoPath)';
    return;
  }
  if (document.visibilityState !== 'visible') {
    lastPollInfo = 'skipped (hidden)';
    return;
  }
  if (busyTaskId !== null || debugOpen || addModalOpen || editingTitleTaskId !== null || noteTaskId !== null || pollingInFlight) {
    return;
  }
  pollingInFlight = true;
  try {
    const res = await callTool('poll_todo', {
      todoPath: board.todoPath,
      lastMtimeMs: board.mtimeMs ?? 0,
      energy: board.energy,
      availableTime: board.availableTime,
    });
    const sc = res.structuredContent as any;
    const t = new Date().toLocaleTimeString();
    if (busyTaskId !== null) return;
    if (sc?.changed && sc.board) {
      board = sc.board as BoardPayload;
      lastPollInfo = `${t} (changed)`;
      render();
    } else {
      lastPollInfo = `${t} (unchanged)`;
    }
  } catch (err: any) {
    lastPollInfo = `err: ${err?.message || err}`;
  } finally {
    pollingInFlight = false;
  }
}

function startPolling() {
  const prev = (window as any).__TODO_NEXT_POLL__;
  if (prev) window.clearInterval(prev);

  (window as any).__TODO_NEXT_POLL__ = window.setInterval(() => {
    void runPollOnce();
  }, 1000);

  if (!(window as any).__TODO_NEXT_VIS_BOUND__) {
    (window as any).__TODO_NEXT_VIS_BOUND__ = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void runPollOnce();
    });
    window.addEventListener('focus', () => {
      void runPollOnce();
    });
  }
}

async function init() {
  (window as any).__TODO_NEXT_HOT_SEQ__ = Number((window as any).__TODO_NEXT_HOT_SEQ__ || 0) + 1;
  if (!(window as any).__TODO_NEXT_ESC_BOUND__) {
    (window as any).__TODO_NEXT_ESC_BOUND__ = true;
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && addModalOpen && !addSubmitting) {
        addModalOpen = false;
        render();
      }
    });
  }
  if (!existingApp) {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    render();
    startPolling();
  } else {
    render();
    await refreshBoard();
    startPolling();
    showToast('UI reloaded!', 'ok');
  }
}

init();
