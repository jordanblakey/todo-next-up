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
  conv: string | null;
}

interface ConvStatus {
  id: string;
  title: string;
  runState: string;
  updateTime?: string | null;
}

interface TaskItem {
  id: string;
  section: string;
  done: boolean;
  standardized: boolean;
  title: string;
  summary: string;
  cleanBody: string;
  meta: TaskMeta;
  details: string[];
  score: number;
  convStatus?: ConvStatus | null;
}

interface BoardPayload {
  todoPath: string;
  exists: boolean;
  mtimeMs?: number;
  discoveredPaths?: string[];
  energy: 'low' | 'medium' | 'high';
  availableTime: '30m' | '2h' | '2h+';
  unstandardizedCount: number;
  doneCount: number;
  totalOpen: number;
  canSpawnViaServer: boolean;
  top5: TaskItem[];
  allOpen: TaskItem[];
}

const ENERGY_CHIPS: { value: 'low' | 'medium' | 'high'; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Med' },
  { value: 'high', label: 'High' },
];

const TIME_CHIPS: { value: '30m' | '2h' | '2h+'; label: string }[] = [
  { value: '30m', label: '30m' },
  { value: '2h', label: '2h' },
  { value: '2h+', label: '2h+' },
];

const existingApp = (window as any).__TODO_NEXT_APP__ as App | undefined;
const app = existingApp || new App({ name: 'TODO.md Next', version: '1.0.0' }, {});
(window as any).__TODO_NEXT_APP__ = app;

let board: BoardPayload | null = (window as any).__TODO_NEXT_BOARD__ || null;
let showAll = false;
let expandedDetails = new Set<string>();
let busyTaskId: string | null = null;
let debugOpen = false;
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

function formatDetailHtml(raw: string): string {
  const cleaned = raw.replace(/^[-*]\s+/, '');
  return esc(cleaned)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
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
    render();
  }
}

async function handleTriage() {
  try {
    showToast('Triaging TODO.md...', 'info');
    const res = await callTool('sweep_todo', {
      todoPath: board?.todoPath,
      energy: board?.energy,
      availableTime: board?.availableTime,
    });
    if (res.structuredContent) {
      board = res.structuredContent as unknown as BoardPayload;
      showToast('TODO.md triaged & prioritized!', 'ok');
      render();
    }
  } catch (err: any) {
    showToast(`Triage failed: ${err?.message || err}`, 'err');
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

async function handleUpdateMeta(taskId: string, patch: Record<string, unknown>) {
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
    }
  } catch (err: any) {
    showToast(`Update failed: ${err?.message || err}`, 'err');
  } finally {
    busyTaskId = null;
    render();
  }
}

async function handleLaunchOrReuse(task: TaskItem, forceNew = false) {
  try {
    busyTaskId = task.id;
    render();
    const res = await callTool('launch_todo_conversation', {
      todoPath: board?.todoPath,
      energy: board?.energy,
      availableTime: board?.availableTime,
      taskId: task.id,
      forceNew,
    });
    const sc = res.structuredContent as any;
    if (!sc) return;

    if (sc.board) {
      board = sc.board as BoardPayload;
    }

    if (sc.reused) {
      showToast(`Reusing tracked conversation (${sc.conversationId.slice(0, 8)}...)`, 'ok');
      return;
    }

    if (sc.createdByServer) {
      showToast(`Spawned conversation ${sc.conversationId.slice(0, 8)}...`, 'ok');
      return;
    }

    if (sc.needsClientSpawn) {
      const caps = app.getHostCapabilities();
      if (!caps?.message) {
        showToast('Cannot spawn from global view without LS env vars.', 'err');
        return;
      }
      const msgRes: any = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: sc.promptText }],
        _meta: { 'com.google.antigravity/message': { target: 'new' } },
      } as any);

      const newConvId = msgRes?._meta?.['com.google.antigravity/message']?.conversationId;
      if (newConvId) {
        const linkRes = await callTool('link_todo_conversation', {
          todoPath: board?.todoPath,
          energy: board?.energy,
          availableTime: board?.availableTime,
          taskId: task.id,
          conversationId: newConvId,
        });
        if (linkRes.structuredContent) {
          board = linkRes.structuredContent as unknown as BoardPayload;
        }
        showToast(`Spawned & linked conversation ${newConvId.slice(0, 8)}...`, 'ok');
      } else {
        showToast('Sent prompt to new conversation.', 'ok');
      }
    }
  } catch (err: any) {
    showToast(`Launch failed: ${err?.message || err}`, 'err');
  } finally {
    busyTaskId = null;
    render();
  }
}

async function handleDetachConv(taskId: string) {
  try {
    busyTaskId = taskId;
    render();
    const res = await callTool('link_todo_conversation', {
      todoPath: board?.todoPath,
      energy: board?.energy,
      availableTime: board?.availableTime,
      taskId,
      conversationId: null,
    });
    if (res.structuredContent) {
      board = res.structuredContent as unknown as BoardPayload;
    }
    showToast('Detached tracked conversation.', 'info');
  } catch (err: any) {
    showToast(`Detach failed: ${err?.message || err}`, 'err');
  } finally {
    busyTaskId = null;
    render();
  }
}

async function handleSendConvToChat(task: TaskItem) {
  const caps = app.getHostCapabilities();
  if (!caps?.message || !task.meta.conv) return;
  try {
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `Continue work on **${task.title}** in its tracked conversation: [${task.title}](conversation://${task.meta.conv})`,
        },
      ],
    });
    showToast('Referenced tracked conversation in chat.', 'ok');
  } catch (err: any) {
    showToast(`Send failed: ${err?.message || err}`, 'err');
  }
}

function renderTaskCard(task: TaskItem) {
  const isBusy = busyTaskId === task.id;
  const isExpanded = expandedDetails.has(task.id);
  const hasConv = Boolean(task.meta.conv);
  const caps = app.getHostCapabilities();
  const canMsg = Boolean(caps?.message);

  const impact = task.meta.impact || 'P2';
  const joy = Number(task.meta.fun) || 3;
  const joyTier = joy >= 5 ? 'p0' : joy === 4 ? 'p1' : joy === 3 ? 'p2' : 'p3';
  const sectionLabel = task.section.replace(/^P[0-3]\s*[—–-]\s*/i, '');

  return `
    <article class="card ${hasConv ? 'card-linked' : ''}" data-task-id="${esc(task.id)}">
      <div class="card-top">
        <div class="card-left">
          <span class="section-tag">${esc(sectionLabel)}</span>
        </div>
      </div>

      <div class="card-title-row">
        <h3 class="card-title">${esc(task.title)}</h3>
      </div>

      ${task.details.length > 0
      ? `<div class="accordion ${isExpanded ? 'accordion-open' : ''}" data-action="toggle-details" data-id="${esc(task.id)}" title="${isExpanded ? 'Click to collapse details' : 'Click to expand details'}">
          <div class="accordion-trigger">
            ${isExpanded
              ? `<span class="accordion-label">Details (${task.details.length})</span><span class="summary-more">▴</span>`
              : `<span class="card-summary">${esc(task.summary)}</span><span class="summary-more">${task.details.length > 1 ? `+${task.details.length - 1} more ` : ''}▾</span>`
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
        <span class="chip chip-tier-${joyTier}">Joy: <strong>${joy}/5</strong></span>
        <span class="chip chip-tier-${esc(impact.toLowerCase())}">Impact: <strong>${esc(impact)}</strong></span>
        <span class="chip chip-energy">Energy: <strong>${esc(task.meta.effort)}</strong></span>
        <span class="chip chip-time">Time: <strong>${esc(task.meta.time)}</strong></span>
      </div>

      <div class="card-footer">
        ${hasConv
      ? `
            <div class="conv-bar">
              <span class="conv-badge">
                <span class="pulse"></span>
                Tracked: <code>${esc(task.meta.conv!.slice(0, 8))}</code>
                ${task.convStatus ? `(${esc(task.convStatus.runState.replace('RUN_STATE_', ''))})` : ''}
              </span>
              <div class="conv-btns">
                ${canMsg ? `<button class="btn-primary btn-sm" data-action="send-conv-chat" data-id="${esc(task.id)}" title="Post clickable conversation link in chat" ${isBusy ? 'disabled' : ''}>Link in Chat</button>` : ''}
                <button class="btn-secondary btn-sm" data-action="copy-conv" data-conv="${esc(task.meta.conv!)}">Copy Link</button>
                <button class="btn-ghost btn-sm" data-action="detach-conv" data-id="${esc(task.id)}" title="Unlink conversation" ${isBusy ? 'disabled' : ''}>Detach</button>
                <button class="btn-secondary btn-sm" data-action="toggle-done" data-id="${esc(task.id)}" title="Mark done in TODO.md" ${isBusy ? 'disabled' : ''}>✓ Mark Done</button>
              </div>
            </div>
          `
      : `
            <div class="footer-actions">
              <button class="btn-primary" data-action="launch-conv" data-id="${esc(task.id)}" ${isBusy ? 'disabled' : ''}>
                ${isBusy ? 'Diving in...' : 'Dive In'}
              </button>
              <button class="btn-secondary" data-action="toggle-done" data-id="${esc(task.id)}" title="Mark done in TODO.md" ${isBusy ? 'disabled' : ''}>
                ✓ Mark Done
              </button>
            </div>
          `
    }
      </div>
    </article>
  `;
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  if (!board) {
    root.innerHTML = `<div class="empty-state">Loading TODO.md...</div>`;
    return;
  }

  const hasMore = board.allOpen.length > 5;
  const items = showAll ? board.allOpen : board.top5;

  root.innerHTML = `
    <header class="header">
      <div class="header-row">
        <div class="header-title-wrap">
          <h1 class="title">TODO.md Next</h1>
          <span class="stats">${board.totalOpen} open · ${board.doneCount} done</span>
        </div>
        <div class="header-controls">
          <div class="debug-wrap">
            <button id="debug-toggle" class="btn-ghost btn-sm" title="Debug & UI Reload">Debug ▾</button>
            ${debugOpen
      ? `<div class="debug-menu">
                    <button id="debug-rebuild-btn" class="debug-item">⚡ Rebuild & Reload UI</button>
                    <button id="debug-refresh-btn" class="debug-item">↻ Refresh View & TODO.md</button>
                    <div class="debug-info">
                      <div>Server spawn: <strong>${board.canSpawnViaServer ? 'yes' : 'no'}</strong></div>
                      <div>Message cap: <strong>${app.getHostCapabilities()?.message ? 'yes' : 'no'}</strong></div>
                    </div>
                  </div>`
      : ''
    }
          </div>
        </div>
      </div>

      <div class="subtitle" title="${esc(board.todoPath)}">
        ${board.discoveredPaths && board.discoveredPaths.length > 1
      ? `<select id="path-select" title="Switch TODO.md">
              ${board.discoveredPaths
        .map((p) => `<option value="${esc(p)}" ${p === board!.todoPath ? 'selected' : ''}>${esc(p)}</option>`)
        .join('')}
             </select>`
      : `<code>${esc(board.todoPath)}</code>`
    }
        <button id="triage-btn" class="btn-primary" title="Triage and standardize TODO.md">
          Triage
        </button>
      </div>

      <div class="filter-bar">
        <div class="filter-group">
          <span class="filter-label">Energy</span>
          <div class="filter-chips">
            ${ENERGY_CHIPS.map(
      (c) => `<button class="filter-chip ${board!.energy === c.value ? 'filter-chip-active' : ''}" data-energy="${c.value}">${c.label}</button>`,
    ).join('')}
          </div>
        </div>
        <div class="filter-group">
          <span class="filter-label">Time</span>
          <div class="filter-chips">
            ${TIME_CHIPS.map(
      (c) => `<button class="filter-chip ${board!.availableTime === c.value ? 'filter-chip-active' : ''}" data-time="${c.value}">${c.label}</button>`,
    ).join('')}
          </div>
        </div>
      </div>
    </header>

    ${toastMsg ? `<div class="toast toast-${toastMsg.kind}">${esc(toastMsg.text)}</div>` : ''}

    <main class="list">
      ${items.length === 0
      ? `<div class="empty-state">No open tasks in TODO.md!</div>`
      : items.map((t) => renderTaskCard(t)).join('')
    }
      ${hasMore
      ? `<button id="show-more-btn" class="btn-secondary show-more-btn">
            ${showAll ? 'Show Top 5 Only ▴' : `Show More (${board.allOpen.length - 5} more) ▾`}
           </button>`
      : ''
    }
    </main>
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
  document.getElementById('triage-btn')?.addEventListener('click', handleTriage);
  document.getElementById('show-more-btn')?.addEventListener('click', () => {
    showAll = !showAll;
    render();
  });
  document.getElementById('debug-toggle')?.addEventListener('click', () => {
    debugOpen = !debugOpen;
    render();
  });
  document.getElementById('debug-rebuild-btn')?.addEventListener('click', handleRebuildAndReload);
  document.getElementById('debug-refresh-btn')?.addEventListener('click', async () => {
    debugOpen = false;
    await refreshBoard();
    showToast('Refreshed TODO.md', 'ok');
  });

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

    el.addEventListener('click', async () => {
      const task = board?.allOpen.find((t) => t.id === id);
      if (action === 'toggle-details') {
        if (expandedDetails.has(id)) expandedDetails.delete(id);
        else expandedDetails.add(id);
        render();
      } else if (action === 'set-fun') {
        const val = Number((el as HTMLElement).dataset.val);
        handleUpdateMeta(id, { fun: val });
      } else if (action === 'set-imp') {
        const val = Number((el as HTMLElement).dataset.val);
        handleUpdateMeta(id, { imp: val });
      } else if (action === 'toggle-done') {
        handleUpdateMeta(id, { done: true });
      } else if (action === 'launch-conv' && task) {
        handleLaunchOrReuse(task, false);
      } else if (action === 'detach-conv') {
        handleDetachConv(id);
      } else if (action === 'send-conv-chat' && task) {
        handleSendConvToChat(task);
      } else if (action === 'copy-conv') {
        const convId = (el as HTMLElement).dataset.conv || '';
        const link = `conversation://${convId}`;
        try {
          await navigator.clipboard.writeText(link);
          showToast(`Copied ${link}`, 'ok');
        } catch {
          showToast(link, 'info');
        }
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
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

let pollingInFlight = false;

function startPolling() {
  const prev = (window as any).__TODO_NEXT_POLL__;
  if (prev) window.clearInterval(prev);

  (window as any).__TODO_NEXT_POLL__ = window.setInterval(async () => {
    if (
      pollingInFlight ||
      !board?.todoPath ||
      document.visibilityState !== 'visible' ||
      busyTaskId !== null ||
      debugOpen
    ) {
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
      if (sc?.changed && sc.board) {
        board = sc.board as BoardPayload;
        render();
      }
    } catch {
      // Ignore transient poll errors
    } finally {
      pollingInFlight = false;
    }
  }, 1000);
}

async function init() {
  (window as any).__TODO_NEXT_HOT_SEQ__ = Number((window as any).__TODO_NEXT_HOT_SEQ__ || 0) + 1;
  if (!existingApp) {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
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
