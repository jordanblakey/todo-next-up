# TODO.md Next

An Antigravity plugin (MCP server + MCP App UI) that turns any `TODO.md` into a prioritized **TODO.md Next** panel ranked by your current **Energy** (`Low` | `Med` | `High`) and **Time** (`30m` | `2h` | `2h+`).

## Features

- **In-place `TODO.md` datastore & always-on auto-triage:** Polls `TODO.md` every 1s (`mtime`-gated), parses messy braindumps (prose paragraphs, plain bullets, numbered lists, `[ ]`/`[-]`/`[x]` items), and heals them into the canonical two-line format:
  ```markdown
  - [ ] **Task Title**
    - `todo: [type:feature | joy:4 | impact:P1 | energy:S | time:2h]`
  ```
- **Canonical section slotting:** Organizes `TODO.md` into `## Triage`, `## P0`–`## P3` (slotted by `impact`), and `## Done` separated by `---` horizontal rules, preserving nested sub-bullets.
- **Zero-friction `+ Add Todo` & inline chip pickers:** Bang out a quick idea in a single-field modal with automatic `Type`, `Joy`, `Impact`, `Energy`, and `Time` estimation—then click any chip to adjust it inline.
- **Direct editor jump:** Left-truncated path selector for discovered `TODO.md` files paired with an **Open** icon button to open the selected file straight in Antigravity IDE for renaming, deleting, or bulk edits.
- **Energy & Time recommendation ranker:** Ranks tasks by **Joy** (`1–5`), **Impact** (`P0–P3`), **Energy** (`XS–XL`), and **Time**, color-coded in positive rarity order (**Emerald** → **Blue** → **Purple** → **Grey**).
- **Top 5 + Show More / Show Less & Accordion Details:** Displays the Top 5 tasks with a **Show More** toggle (and **Show Less** slotted after 4 tasks when expanded so you never have to scroll to collapse) plus click-to-expand detail accordions.
- **Start / Continue & In-Progress Tracking:** Marks tasks `[-]` (**In Progress**) and sends formatted task context straight into your active conversation (or copies the prompt when host messaging is unavailable).

## Installation

```bash
git clone https://github.com/jordanblakey/todo-next-up.git ~/.gemini/config/plugins/todo-next-up
cd ~/.gemini/config/plugins/todo-next-up
npm install
npm run build:ui
```

Open **TODO.md Next** from Antigravity's left sidebar or side-pane `+` menu.
