---
name: todo-next-up
description: >-
  Convert any workspace TODO.md into a prioritized TODO.md Next panel ranked by
  energy level, available time, effort, fun, and P0-P3 impact, and triage messy
  action lists into the canonical TODO.md format.
---

# TODO.md Next

Use the `todo-next-up` MCP server tools whenever the user wants to prioritize `TODO.md`, open the **TODO.md Next** panel, or triage/standardize a messy `TODO.md`.

## Tools

- `open_next_up`: Opens the interactive **TODO.md Next** MCP App (available in the side pane `+` menu and left sidebar). Auto-triages/sweeps `TODO.md` on load and ranks tasks by the user's current Energy (`low` | `medium` | `high`) and Time (`30m` | `2h` | `2h+`).
- `sweep_todo`: Triages and standardizes *any* `TODO.md` — even a messy list of plain bullets, numbered items, or unformatted notes in a new repo — into the canonical format.

## Canonical Triage & Standard Format Rules

When triaging or rewriting `TODO.md` (whether via `sweep_todo` or directly):

1. **Always place the `todo:` annotation immediately after `**Title**`** (never at the end of a long inline description):
   ```markdown
   - [ ] **Task Title** — `todo: [type:feature | joy:4 | impact:P0 | energy:S | time:2h]`
   - [-] **In-Progress Task** — `todo: [type:bug | joy:3 | impact:P1 | energy:S | time:1h]`
   - [x] **Done Task** — `todo: [type:bug | joy:3 | impact:P1 | energy:S | time:2h]` — optional inline summary...
   ```
   - Checkbox states: `[ ]` = open, `[-]` = in progress, `[x]` = done.
2. **Shoehorn any messy list into this format:**
   - Convert plain `- item`, `* item`, `1. item`, or `[ ] item` lines into `- [ ] **Title** — \`todo: [...]\`` (bolding the title and preserving any trailing description after the `todo:` tag).
   - Standardize `[x]` done items too.
   - Estimate missing `joy` (`1`–`5`), `impact` (`P0`–`P3`, where `P0` is highest opportunity), `energy` (`XS` | `S` | `M` | `L` | `XL`), and `time` (`15m` | `30m` | `1h` | `2h` | `4h` | `1d` | `3d`) whenever absent.
   - **Joy Rubric (`1`–`5`):** Differentiate tasks instead of defaulting to `3`:
     - `1`: Pure release prep, cleanup, or repetitive chores (e.g., flipping release flags, boilerplate config).
     - `2`: Gating, plumbing, or build/deploy maintenance (e.g., demo caps, CI tweaks, wiring).
     - `3`: Solid QoL, settings, accessibility, or straightforward bug fixes.
     - `4`: Rewarding polish, visuals, audio, tooling, or juicy improvements.
     - `5`: Exciting core gameplay, new modes, creative features, or high-fun prototypes.
3. **Canonical section separation:**
   - Separate `## Triage`, the `## P0`–`## P3` priority area, and `## Done` with `---` horizontal rules.
   - Tier headings use a plain-text importance label: `## P0 — Critical`, `## P1 — High`, `## P2 — Medium`, `## P3 — Low`. Tiers express **impact only**, never task category — a bug, feature, or polish item can be in any tier (e.g. a P2 bug).
4. **Type annotation:** every task carries `type:<category>` as the first field of the tag, auto-detected when missing: `bug` | `feature` | `polish` | `refactor` | `chore` | `docs` | `planning` | `research`.
   ```markdown
   - [ ] **Fix audio crackle** — `todo: [type:bug | joy:4 | impact:P1 | energy:S | time:2h]`
   ```
