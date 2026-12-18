---
name: todo-next-up
description: >-
  Convert a workspace TODO.md into a prioritized Next Up panel ranked by effort,
  implementation time, fun, and importance; sweep and standardize TODO.md; and
  launch or reuse tracked conversations for top tasks.
---

# Todo Next Up

Use the `todo-next-up` MCP server tools whenever the user wants to prioritize `TODO.md`, open the Next Up panel, sweep/standardize `TODO.md`, or start/resume a conversation for a top task.

## Tools

- `open_next_up`: Opens the interactive **Next Up** MCP App (available in the side pane `+` menu, left sidebar, and inline in chat). Shows the Top 5 tasks and the full task sweep view.
- `sweep_todo`: Rewrites all items in `TODO.md` (open, `## Triage`, and `[x]` done items) into the standard metadata format, estimating `effort`, `time`, `fun`, and `impact` (`P0`–`P3`) whenever details are absent:
  `` - [ ] **Task Title** — `todo: [effort:S | time:2h | fun:4 | impact:P1]` ``
  preserving all headings and nested bullet details. Any unstandardized items in a `## Triage` section are also automatically coerced and estimated on load.
- `launch_todo_conversation`: Checks if the selected open task already has a tracked `conv:<id>` in `TODO.md`. If that conversation still exists, it reuses it and returns `[Title](conversation://<id>)`. Otherwise it spawns a new conversation with the task's full context and writes `conv:<id>` back into `TODO.md`.

## Standard Format

```markdown
- [ ] **Task Name** — `todo: [effort:S | time:2h | fun:4 | impact:P0 | conv:optional-id]`
```

- `effort`: `XS` | `S` | `M` | `L` | `XL`
- `time`: e.g. `15m`, `30m`, `1h`, `2h`, `4h`, `1d`, `3d`
- `fun`: `1`–`5`
- `impact`: `P0` | `P1` | `P2` | `P3`
- `conv`: optional tracked Antigravity `conversationId` (automatically cleared when the task is checked `[x]` or if the conversation is deleted/archived).
