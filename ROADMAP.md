# Roadmap

This document tracks **non-committed** future work for the Emailens VS Code
extension. None of these items have promised timelines. They're listed here so
contributors and users can:

- See the direction the extension may grow
- Open focused bug reports against specific gaps instead of broad "feature requests"
- Comment / 👍 to signal which items they'd actually use (signal helps prioritize)

For the issue tracker philosophy: **bugs and concrete requests go in
[Issues](https://github.com/emailens/vscode/issues). Open-ended ideas live
here.** The reasoning behind the milestones is in
[docs/SCOPE.md](./docs/SCOPE.md), which is the original scoping document and is
not kept current — this file is the status.

---

## Shipped

- [x] Diagnostics as you type, on the characters that caused them
- [x] Every occurrence of a rule underlined, not just the first
- [x] One finding per problem rather than one per client
- [x] Per-client preview with dark mode, score chips and live re-render
- [x] Preview containment: sandbox, CSP, remote images off by default
- [x] Quick Fixes for mechanical repairs; engine snippets offered to copy
- [x] Support hovers for the property under the cursor
- [x] Linked stylesheets analysed, with findings reported in the stylesheet
- [x] Partials recognised, so whole-email checks don't fire on a fragment
- [x] Project config via `.emailensrc` / `package.json#emailens`
- [x] MJML templates, compiled with the workspace's own compiler

## Considering

### Maizzle and React Email sources

MJML now compiles and lints (see Shipped). Neither of these does.

**Maizzle:** version 6 moved to Vue single-file components — `render()` takes
an SFC source or a path, not the `.html`-with-front-matter of Maizzle 4 and 5.
Supporting it means deciding which major versions to serve and how to detect a
`.vue` file that is an email, and rendering an SFC raises the same
execute-the-user's-code question as React Email.

**React Email:** its templates are JavaScript, so compiling one means executing
it, with the workspace's React and its own imports, on every keystroke. That is
a sandboxing decision rather than a plumbing one. The engine already has a
`SandboxStrategy` for the question; the work is deciding which strategy an
editor should use and how a user opts in.

### Per-character positions for compiled templates

A finding in an MJML template is underlined only where its declaration is
unambiguous in the source, and reported against the file otherwise.

**Why not now:** it needs source maps out of the compile step
([engine#7](https://github.com/emailens/engine/issues/7)), which needs upstream
work in MJML and Maizzle. Guessing is the one thing worse than no position.

### Issues tree view, grouped by client

The Problems panel is organised by file. "Which clients is this email worst in,
and why" is a different question, and a tree can answer it.

**Why not now:** the status bar and the preview's score chips cover most of it.
Worth building when someone says the panel isn't enough.

### Compare with git HEAD

`diffResults()` already exists in the engine: "+8 gmail-web, −12
outlook-windows, 2 introduced" after an edit.

**Why not now:** wants a place to live — a panel, a status bar item, a code
lens — and that decision is easier once the tree view question is settled.

### Real screenshots and share links

`emailens.dev` renders emails in real clients and hosts shareable previews. Both
need an API key, which means an auth flow, quota handling and failure states.

**Why not now:** everything shipped so far works offline with no account. That's
worth keeping as the default experience, so the hosted layer has to be genuinely
optional rather than the point.

### AI fixes

`generateFixPrompt()` and `generateAiFix()` in the engine handle the structural
repairs a lightbulb can't — table layouts, VML, MSO conditionals. Two routes:
the editor's own model via `vscode.lm` (no key for Copilot users), or a key in
SecretStorage.

**Why not now:** worth doing after the mechanical fixes have been used in anger,
so the boundary between "apply this" and "ask a model" is drawn from evidence.

### Declaration-level anchoring inside inline styles

An inline style anchors on the whole `style="…"` attribute; underlining the
single declaration would need the attribute's raw source, which the DOM doesn't
keep.

**Why not now:** wants an engine change, and it may not be annoying enough in
practice to justify one. Feedback welcome.

### Language Model Tool

Exposing the audit to Copilot Chat and Cursor via `vscode.lm.registerTool`, so
an assistant in the editor can see what the linter sees — the same surface
[`@emailens/mcp`](https://github.com/emailens/mcp) gives other clients.

---

## How to influence the roadmap

- **Found a specific bug?** Open an [issue](https://github.com/emailens/vscode/issues/new) with the email that triggers it. That's the highest-signal contribution.
- **Want a roadmap item to move up?** 👍 the corresponding section here, or comment with your use case.
- **Want to implement one yourself?** Comment to claim it and we'll graduate it to a tracked issue with scoping help. [CONTRIBUTING.md](./CONTRIBUTING.md) has the architecture.
