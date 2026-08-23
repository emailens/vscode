# Contributing to the Emailens VS Code extension

Contributions are welcome! Please [open an issue](https://github.com/emailens/vscode/issues) to discuss your idea before submitting a PR.

Have a question or want to share how you're using Emailens? Start a thread in [GitHub Discussions](https://github.com/emailens/engine/discussions).

## Getting Started

```bash
git clone https://github.com/emailens/vscode.git
cd vscode
bun install
bun test src/__tests__       # the vscode-free core, and the real MJML
bun run test:integration     # a real VS Code, loading the real extension
bun run build                # esbuild → out/extension.js
bun run typecheck            # tsc --noEmit
```

`test:integration` downloads VS Code the first time (~330 MB, cached in
`.vscode-test/`) and needs a display — on a headless machine, prefix it with
`xvfb-run -a`.

**bun, not npm**, matching the other Emailens repos.

Press <kbd>F5</kbd> — **Run Extension**. A second window opens with `samples/`
as its folder and the extension loaded from source, rebuilding on save. That
folder is there because an extension that lints email is untestable without an
email, and because several of the things it decides — the project config, a
linked stylesheet, resolving the workspace's own MJML compiler — only exist
when a folder is open. `samples/README.md` says what each file demonstrates.

The suites cannot tell you whether forty squiggles on a real campaign is useful
or whether the preview reads well at your window size.
[docs/MANUAL-TESTING.md](./docs/MANUAL-TESTING.md) is the pass for that, and it
is the last thing between a green build and a release.

## Architecture Overview

The rule this codebase follows: **anything that can be written without the
`vscode` module, is.** Editor integration is a thin mapping layer over pure
functions, which is what makes the interesting parts testable against real
emails without launching an editor.

```
src/
├── extension.ts          # The only file that imports `vscode`
├── report.ts             # AuditReport → findings (positions, severities, client merging)
├── fixes.ts              # A finding → a concrete edit, or an engine snippet to copy
├── hover.ts              # The property under the cursor → its support table
├── sharded.ts            # Linked stylesheets and partials (see below)
├── compile.ts            # MJML, via the workspace's own compiler
├── workspace-config.ts   # .emailensrc / package.json#emailens over editor settings
├── preview/
│   ├── content.ts        # The webview's markup — CSP, sandbox, escaping
│   └── panel.ts          # Panel lifecycle and messaging
└── __tests__/            # bun test, one file per module
```

### What each layer decides

| Module | Question it answers |
|---|---|
| `report.ts` | What gets underlined, where, and with what message |
| `fixes.ts` | Can this be repaired mechanically, and by editing which characters |
| `sharded.ts` | Is this file a whole email, and where did this finding really come from |
| `compile.ts` | Is this HTML at all, who can turn it into HTML, and may a finding claim a position |
| `preview/content.ts` | What may the previewed email do (nothing, by default) |
| `extension.ts` | Which VS Code API says all of that |

### Findings, not diagnostics

`toFindings()` expands and collapses in two directions at once. A property that
breaks in twelve elements is one engine warning carrying twelve positions, and
each becomes its own underline. The same property broken in six clients is six
engine warnings at one position, and they collapse into one finding that names
the clients — otherwise the editor stacks six identical squiggles on the same
characters and buries the problem.

### Emails split across files

An email is usually not one file, so `sharded.ts` handles two cases:

- A local `<link rel="stylesheet">` is folded into the HTML before analysis, and
  the merge records where every stretch of the merged document came from, so a
  finding in the stylesheet is reported in the stylesheet. Inlining shifts every
  offset after the link, and `originOf()` undoes that.
- A file with no `<html>` or `<body>` is a fragment. The checks that describe a
  whole email are dropped for it, because they belong to the file that will
  include it.

Handlebars and Liquid includes are deliberately not resolved. Guessing at
someone's template engine is not this extension's job.

### MJML

MJML is, though, because it has one compiler and it is already in the project.
`compile.ts` holds three decisions worth knowing:

- **The compiler is resolved from the workspace**, with `createRequire`
  anchored at the workspace's `package.json`. Bundling MJML would more than
  double the extension and still pin the wrong version. The tests assert that a
  workspace *without* one resolves to nothing — the failure mode being a
  resolver that quietly finds our copy instead.
- **Validation notes are findings, not failures.** MJML returns HTML *and* a
  list of complaints; a template can be entirely renderable and still collect
  several. Fail only when no HTML came back.
- **A position is earned or absent.** Compiling loses the map back to source,
  so a finding is placed only where its declaration occurs exactly once in the
  template. Everything else says `(in the compiled output)` and sits on the
  file. If you are tempted to anchor the rest at line 1, don't: an underline
  on the wrong characters reads as a fact.

**Test against the real MJML, not a stub.** `mjml` is a devDependency for this
reason. The first version of this feature was tested against a stub that spoke
the protocol I assumed MJML had, and it passed with two bugs in it: any
validation complaint was treated as fatal, so `font-size="1rem"` — the example
in our own README — reported "did not compile" while throwing away 3.9KB of
working HTML. A stub proves a mock returns what the mock was told to return.

## Testing

Two suites, and both exist for a reason.

`src/__tests__` runs the **real engine** against **real HTML** and assert on the source
text at each position, not on line numbers:

```ts
const finding = findings().find((f) => f.code === "insecure-link");
expect(underlined(finding)).toBe('href="http://example.com"');
```

A range that is off by one still looks plausible in a snapshot and is wrong in
the editor. Two rules follow from that:

1. **Fix tests apply the fix and re-audit.** An edit at the wrong offset still
   produces text that reads fine; only re-auditing proves the finding is gone.
2. **Preview tests assert containment**, not appearance — the sandbox
   attributes, both CSP states, that a `<script>` in the email cannot escape the
   `srcdoc`, and that the escaped email round-trips character for character.

`src/integration` runs inside a real VS Code and covers what the first suite
structurally cannot: that the extension activates, that diagnostics reach the
Problems panel on the right characters, that a lightbulb produces an edit that
repairs the file, that a stylesheet's findings land in the stylesheet, and that
an `.mjml` file is compiled by the real MJML from the workspace's
`node_modules` and linted from its output. It opens
`src/integration/workspace` as a real folder, because "the workspace's
compiler" is only a meaningful phrase when a workspace is open.

It earned its place immediately. The first run failed all of it because
the bundle threw on load: `css-tree`'s ESM build calls
`createRequire(import.meta.url)`, which is `undefined` once bundled to
CommonJS, so the module died before `activate()` was called. Unit tests import
the sources directly and never see the bundle, so nothing else in the project
could have caught it — and it would have shipped as "the extension does
nothing". `build.mjs` now resolves such packages to their CommonJS build.

## How to add a Quick Fix

1. Add an entry to `REPAIRS` in `src/fixes.ts`, keyed by the engine's rule name.
   It receives the finding's slice of the document and returns an offset, a
   length and replacement text.
2. Return `undefined` rather than guessing. A fix that fights an explicit choice
   — an image that already sets `display:inline` — is worse than no fix.
3. Add a test that applies it to real HTML and re-audits.

Only mechanical, unambiguous repairs belong there. Anything needing judgement —
a table layout, VML for rounded corners — is a prompt for an AI fix, not a
lightbulb.

## PR Guidelines

- One concern per PR.
- `bun test src/__tests__`, `bun run typecheck` and `bun run build` all clean.
- `bun run test:integration` too, for anything touching activation, diagnostics,
  code actions, hovers or the preview panel.
- New behaviour comes with a test that would fail without it.
- Say what you verified.

### Commit Convention

Conventional commits, matching the other Emailens repos:

```
feat: add a hover for at-rules
fix(preview): keep scroll position when the client changes
chore: release 0.2.0
```

## Releasing

See [RELEASING.md](./RELEASING.md) — the order across the four repositories
matters, and three of the Marketplace's requirements are only discoverable by
running `vsce package`.

## Code of Conduct

This project follows the [Contributor Covenant](./CODE_OF_CONDUCT.md).

## License

MIT — Copyright 2025 [Emailens](https://emailens.dev)
