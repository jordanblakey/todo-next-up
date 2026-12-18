# TODO.md Next

An Antigravity plugin (MCP server + MCP App UI) that turns any `TODO.md` into a prioritized **TODO.md Next** panel ranked by your current **Energy** (`Low` | `Med` | `High`) and **Time** (`30m` | `2h` | `2h+`).

## Features

- **In-place `TODO.md` datastore & auto-triage:** Parses messy braindumps (prose paragraphs, plain bullets, numbered lists, `[ ]`/`[x]` items) and rewrites them into the canonical format placed right after each title:
  ```markdown
  - [ ] **Task Title** — `todo: [joy:4 | impact:P1 | energy:S | time:2h]`
  ```
- **Canonical section slotting:** Organizes `TODO.md` into `## Triage`, `## P0`–`## P3` (slotted by `impact`), and `## Done` separated by `---` horizontal rules, preserving nested sub-bullets.
- **Energy & Time recommendation ranker:** Ranks tasks by **Joy** (`1–5`), **Impact** (`P0–P3`), **Energy** (`XS–XL`), and **Time**, color-coded in positive rarity order (**Green** → **Electric Blue** → **Purple** → **Grey**).
- **Top 5 + Show More & Accordion Details:** Displays the Top 5 tasks with a **Show More** toggle and click-to-expand markdown detail accordions.
- **Dive In & Tracked Conversations:** Spawns a new Antigravity conversation with full task context, records `conv:<id>` in `TODO.md`, and tracks/links it until the task is marked done or the conversation is removed.
- **Live 1s `mtime`-gated sync & Debug menu:** Polls `TODO.md` `mtimeMs` every 1s (with a global **Auto-Poll: ON/OFF** toggle and **Rebuild & Reload UI** in **Debug ▾**).

## Installation

```bash
git clone https://github.com/jordanblakey/todo-next-up.git ~/.gemini/config/plugins/todo-next-up
cd ~/.gemini/config/plugins/todo-next-up
npm install
npm run build:ui
```

Open **TODO.md Next** from Antigravity's left sidebar or side-pane `+` menu.
