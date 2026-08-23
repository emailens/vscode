<div align="center">

**Emailens — the rendering linter for email, in your editor**

</div>

Every other email preview shows you Chrome. This one shows you Outlook.

`emailens` lints HTML emails as you write them: 250+ CSS properties across 21
email clients, plus spam, accessibility, link, image, overflow and template
checks — offline, no account, no network.

## Status

**M0 — diagnostics.** Linting as you type, findings placed on the line that
caused them, worst-client score in the status bar. Preview, quick fixes and
hosted screenshots are next; see [docs/SCOPE.md](docs/SCOPE.md) for the plan.

## What it reports

Everything [`@emailens/engine`](https://github.com/emailens/engine) checks, on
the exact source that caused it:

| | |
|---|---|
| CSS compatibility | per client, with the clients named on one underline rather than 21 |
| Content overflow | fixed widths wider than the frame, unbreakable strings |
| Visual bugs | gradients with no fallback colour, font stacks with no web-safe fallback |
| Spam | 45+ signals modelled on SpamAssassin, CAN-SPAM and GDPR |
| Accessibility | contrast, alt text, heading order, semantics |
| Links, images | broken and insecure hrefs, missing dimensions, tracking pixels |
| Inbox preview, size | subject and preheader truncation, Gmail's 102 KB clip |
| Template variables | unresolved merge tags across 6 template systems |

A rule broken by twelve elements underlines twelve elements, not one — the
engine records every occurrence, and each gets its own squiggle.

## Settings

| Setting | Default | |
|---|---|---|
| `emailens.enable` | `true` | |
| `emailens.include` | `["**/*.html", "**/*.htm"]` | Set to `emails/**/*.html` in a repo where most HTML isn't email |
| `emailens.run` | `onType` | Or `onSave` |
| `emailens.clients` | all 21 | Client IDs to report on |
| `emailens.skip` | none | Checks to omit |
| `emailens.maxOccurrencesPerRule` | `20` | So one mistake can't fill the Problems panel |

## Commands

- **Emailens: Lint This Email**
- **Emailens: Show Full Report** — per-client scores and the raw report, also on the status bar

## Development

```bash
npm install
npm run build      # esbuild bundle -> out/extension.js
npm run typecheck
npm test           # bun test — the report layer, against the real engine
```

Press <kbd>F5</kbd> in VS Code to launch an Extension Development Host.

The linting logic lives in `src/report.ts`, which imports no `vscode` API: it
turns an engine report into plain findings, so it can be tested against real
emails without an editor. `src/extension.ts` maps those onto VS Code's
diagnostics.

> **Note:** this requires `@emailens/engine` 0.10.2, which is not on npm yet.
> Until it is, link a local checkout: `npm link ../engine`.

## Related

- [`@emailens/engine`](https://github.com/emailens/engine) — the analysis engine
- [`@emailens/cli`](https://github.com/emailens/cli) — same checks in the terminal and CI
- [`@emailens/mcp`](https://github.com/emailens/mcp) — same checks for AI assistants
- [emailens.dev](https://emailens.dev) — hosted previews and real screenshots

MIT
