---
name: todo-next-up
description: >-
  Convert any workspace TODO.md into a prioritized TODO.md Next panel ranked by
  energy level, available time, effort, fun, and P0-P3 impact; triage messy
  action lists into the canonical TODO.md format; and launch or reuse tracked
  conversations for top tasks.
---

# TODO.md Next

Use the `todo-next-up` MCP server tools whenever the user wants to prioritize `TODO.md`, open the **TODO.md Next** panel, triage/standardize a messy `TODO.md`, or start/resume a conversation for a top task.

## Tools

- `open_next_up`: Opens the interactive **TODO.md Next** MCP App (available in the side pane `+` menu and left sidebar). Auto-triages/sweeps `TODO.md` on load and ranks tasks by the user's current Energy (`low` | `medium` | `high`) and Time (`30m` | `2h` | `2h+`).
- `sweep_todo`: Triages and standardizes *any* `TODO.md` — even a messy list of plain bullets, numbered items, or unformatted notes in a new repo — into the canonical format.
- `launch_todo_conversation`: Checks if the selected open task already has a tracked `conv:<id>` in `TODO.md`. If that conversation still exists, it reuses it and returns `[Title](conversation://<id>)`. Otherwise it spawns a new conversation with the task's full context and writes `conv:<id>` back into `TODO.md`.

## Canonical Triage & Standard Format Rules

When triaging or rewriting `TODO.md` (whether via `sweep_todo` or directly):

1. **Always place the `todo:` annotation immediately after `**Title**`** (never at the end of a long inline description):
   ```markdown
   - [ ] **Task Title** — `todo: [effort:S | time:2h | fun:4 | impact:P0 | conv:optional-id]`
   - [x] **Done Task** — `todo: [effort:S | time:2h | fun:3 | impact:P1]` — optional inline summary...
   ```
2. **Shoehorn any messy list into this format:**
   - Convert plain `- item`, `* item`, `1. item`, or `[ ] item` lines into `- [ ] **Title** — \`todo: [...]\`` (bolding the title and preserving any trailing description after the `todo:` tag).
   - Standardize `[x]` done items too (and omit/clear `conv:` on done items).
   - Estimate missing `effort` (`XS` | `S` | `M` | `L` | `XL`), `time` (`15m` | `30m` | `1h` | `2h` | `4h` | `1d` | `3d`), `fun` (`1`–`5`), and `impact` (`P0`–`P3`, where `P0` is highest opportunity) whenever absent.
3. **Canonical section separation:**
   - Separate `## Triage`, the `## P0`–`## P3` priority area, and `## Done` with `---` horizontal rules.
