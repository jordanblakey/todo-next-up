# TODO.md Next

An Antigravity plugin (MCP server + MCP App UI) that turns a workspace `TODO.md` into a prioritized **TODO.md Next** panel ranked by **Effort**, **Implementation Time**, **Fun**, and **Impact**.

## Features

- **In-place `TODO.md` datastore**: Parses open `- [ ]` tasks and rewrites them into a clean, human-readable standard format (`todo: [effort:S | time:2h | fun:3 | imp:5]`) while preserving headings, `[x]` done items, and nested sub-bullets.
- **Top 5 Prioritization**: Ranks tasks using **Balanced**, **Quick Wins**, **High Impact**, or **Max Fun** presets, plus an **All Open** sweep view.
- **Expandable Accordion Details**: Shows a 1-line truncated preview that expands on click to show formatted sub-bullets.
- **Tracked Conversation Spawning & Reuse**: Launches a new Antigravity conversation with the task's full context injected, records `conv:<conversationId>` in `TODO.md`, and reuses that conversation as long as the todo remains open and active.
- **Fast UI Iteration**: Built-in **Debug ▾** menu to rebuild `dist/app.html` via `esbuild` and hot-swap CSS in place.

## Installation

```bash
git clone https://github.com/jordanblakey/todo-next-up.git ~/.gemini/config/plugins/todo-next-up
cd ~/.gemini/config/plugins/todo-next-up
npm install
npm run build:ui
```

Then open **TODO.md Next** from Antigravity's left sidebar or side-pane `+` menu.
