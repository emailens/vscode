<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/wordmark-dark.png">
  <img src="docs/wordmark-light.png" alt="emailens" width="320">
</picture>

**The rendering linter for email, in your editor**

[![CI](https://github.com/emailens/vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/emailens/vscode/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![tests](https://img.shields.io/badge/tests-188%20passing-brightgreen)]()
[![engine](https://img.shields.io/badge/%40emailens%2Fengine-0.10.4-informational)](https://github.com/emailens/engine)
[![GitHub stars](https://img.shields.io/github/stars/emailens/vscode?style=flat)](https://github.com/emailens/vscode/stargazers)

[Preview](#preview) · [Split Across Files](#emails-split-across-files) · [MJML](#mjml) · [Quick Fixes](#quick-fixes) · [Severity](#severity-per-rule) · [Ignoring a Finding](#ignoring-a-finding) · [Settings](#settings) · [Roadmap](./ROADMAP.md) · [The State of Email CSS](https://emailens.dev/email-css/report)

</div>

Every other email preview shows you Chrome. This one shows you Outlook.

![The preview panel showing a receipt email rendered through Outlook Classic](docs/preview.png)

`emailens` lints HTML and MJML emails as you write them: 255 CSS and HTML
features across 21 email clients, plus spam, accessibility, link, image,
overflow and template checks — offline, no account, no network.

An `.mjml` file is compiled with your project's own compiler before it is
linted and previewed, so what you see is the HTML that gets sent. Maizzle and
React Email are [not covered yet](#mjml); lint their built output for now.

## Status

**M1 complete, and MJML templates are in.** Linting as you type, a live
per-client preview, Quick Fixes, support hovers, project config, emails split
across files, and MJML sources compiled with your project's own compiler. Hosted screenshots, share links and AI fixes are next; see
[docs/SCOPE.md](docs/SCOPE.md) for the plan.

## Preview

`Emailens: Open Preview to the Side` renders the email **transformed for a
chosen client** — Gmail's stripped `<style>`, Outlook's Word engine, Apple
Mail's WebKit — not the browser's idea of it. Pick a client from the dropdown or
the score chips, toggle the client's dark mode, and it re-renders as you type.

Remote images are **off by default**: an email's images are also its tracking
pixels, and previewing a campaign shouldn't tell the sender you opened it. The
email renders in a sandbox with no scripts and no same-origin access, under a
content security policy that blocks every other network request.

## Emails split across files

Real projects rarely keep an email in one document, so neither does the linter.

**CSS in its own file.** A local `<link rel="stylesheet">` is read and folded in
before analysis, so the rules in it are actually checked — and a finding in the
stylesheet is reported *in the stylesheet*, on its own line, not against the
`<link>` tag. Editing the CSS re-lints every email that uses it. The link itself
is still flagged: email clients drop external stylesheets, so a build step has
to inline it before sending. Turn the whole thing off with
`emailens.resolveStylesheetLinks`.

**Partials.** A file with no `<html>` or `<body>` is treated as a fragment, and
the checks that describe a whole email — missing lang, missing charset, no
subject line, no unsubscribe link, Gmail's clipping limit — are suppressed for
it. What the fragment can get wrong on its own, it is still told about.

What is *not* covered: Handlebars, Liquid and friends (`{{> header }}`,
`{% include %}`) are not resolved, because the extension does not guess at your
template engine. MJML *is* compiled, with your own compiler — see below. For
anything else, lint the built output, in the editor or with
[`@emailens/cli`](https://github.com/emailens/cli) in CI.

## MJML

An `.mjml` file is compiled before analysis and then linted and previewed like
any other email. Outlook's Word engine on your actual MJML template, without a
build step and without leaving the editor.

**Your compiler, not ours.** The extension resolves `mjml` from *your*
`node_modules`, so the output it lints is the output your build produces.
Nothing is bundled: MJML installs 56MB of dependencies, more than this whole
extension, and a pinned copy would be the wrong version. A workspace without it
is told which package to add, rather than quietly linting nothing.

**MJML's own complaints come through too.** It objects to `font-size="1rem"`
because it wants px, and compiles it anyway — that note lands in the Problems
panel on the line it belongs to. A template that MJML merely disapproves of
still gets linted; only one it cannot parse at all is reported as a failure.

**Positions are earned, not guessed.** Compiling loses the map from output back
to source, so a finding is underlined only where its declaration occurs exactly
once in your template. Everything else is reported against the file and says so
— `(in the compiled output)`. Two plausible places to point means guessing, and
an underline on the wrong characters reads as a fact. Per-character positions
need source maps out of the compile step
([engine#7](https://github.com/emailens/engine/issues/7)).

**Restricted Mode.** Compiling runs code from the folder you opened, so it
waits for you to trust the workspace. HTML emails are linted either way — they
execute nothing.

**Not yet: Maizzle and React Email.** Maizzle 6 templates are Vue single-file
components, which is a different question from compiling markup and deserves
its own answer. React Email templates are JavaScript, so compiling one means
executing it. For both, lint the built output for now.

## Quick Fixes

Where a repair is mechanical, the lightbulb applies it: `http://` to `https://`,
an empty `alt` on an image that has none, `lang` on `<html>`, a charset in
`<head>`, `display:block` on an image. Where it needs judgement — VML for
rounded corners, a table instead of flexbox — the engine's snippet is offered to
copy rather than applied for you.

**Fix all of them at once** with `Emailens: Fix All Problems`, or on every save,
the way your other linters already work:

```jsonc
"editor.codeActionsOnSave": {
  "source.fixAll.emailens": "explicit"
}
```

Only the mechanical repairs — the copy-a-snippet ones need judgement, and
fix-all must not quietly become fix-all-plus-guesses in a file you are about to
send. Repairs that would land on the same characters stand down rather than
taking the whole batch with them, and are applied on the next pass. Every
repair checks the text it is about to change and backs out if it has moved, so
running it twice never edits anything a second time.

## Severity per rule

`emailens.skip` takes out a whole category. Often what you want is one rule:

```jsonc
"emailens.rules": {
  "border-radius": "error",
  "font-size": "off"
}
```

Keyed by the code shown in the Problems panel — a CSS property
(`border-radius`) or a rule id (`img-missing-alt`) — and set to `error`,
`warning`, `info` or `off`. A team that cannot fix every `info` today should
not have to switch accessibility off to stop seeing them, and a team shipping
to Outlook-heavy lists should be able to promote one property rather than
reading 200 informational findings to find it.

Put it in `.emailensrc` instead of your settings to make it the team's, and to
have [`@emailens/cli`](https://github.com/emailens/cli) apply the same
severities in CI. A rule demoted in the editor that still fails the build is
the worst of both. A severity that is not one of the four is named in the
Emailens output channel and ignored, rather than quietly leaving a rule on
that you believe is off.

## Ignoring a finding

Sometimes the linter is wrong, or right and overruled. A deliberate `http://`
link to a staging host, a `border-radius` on an element nobody reads in
Outlook, a caniemail cell that lags reality. Turn it off where the decision was
made:

```html
<!-- emailens-disable-next-line insecure-link -->
<a href="http://staging.internal/preview">Preview</a>

<a href="http://staging.internal/preview">Preview</a> <!-- emailens-disable-line insecure-link -->

<!-- emailens-disable border-radius -->
…
<!-- emailens-enable -->

<!-- emailens-disable-file no-unsubscribe-link -- transactional, not marketing -->
```

Name no rule and everything on that line is silenced. Anything after `--` is a
reason, kept for the report and ignored otherwise. Rules are tracked
independently, so `disable a`, `disable b`, `enable a` leaves `b` off. A
`disable` with no `enable` runs to the end of the file.

Inside a `<style>` block and in linked stylesheets, write it as a CSS comment —
`/* emailens-disable-next-line border-radius */`. An HTML comment there is a
syntax error. The lightbulb picks the right one for you: every finding offers
**Ignore … on this line** below its repair.

Findings that describe the whole email — no unsubscribe link, over Gmail's
clipping limit — have no line to point at, so only `emailens-disable-file`
reaches them, and the lightbulb offers that instead. The same is true of most
findings in an `.mjml` template, whose positions live in the compiled output
rather than your source.

`Emailens: Show Full Report` counts what a file suppressed and names any
directive that silenced nothing, because a stale disable comment outlives the
problem it was written for and nothing else would ever mention it.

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

## Reading about a rule

Every finding that caniemail documents links to its page from the Problems
panel and the hover — click `border-radius` and you get
[the support table](https://www.caniemail.com/features/css-border-radius/)
rather than a search box. 250 of the 255 features have one. The rules that are
ours rather than caniemail's, like `img-missing-alt`, have no page and stay
plain text: a link to a 404 is worse than no link.

A finding reported in a linked stylesheet says which email pulled it in. Open
`styles.css` on its own and the Problems panel used to be a list of email
problems with no email in sight.

## Settings

| Setting | Default | |
|---|---|---|
| `emailens.enable` | `true` | |
| `emailens.include` | `["**/*.html", "**/*.htm", "**/*.mjml"]` | Set to `emails/**/*.html` in a repo where most HTML isn't email |
| `emailens.run` | `onType` | Or `onSave` |
| `emailens.clients` | all 21 | Client IDs to report on |
| `emailens.skip` | none | Checks to omit |
| `emailens.maxOccurrencesPerRule` | `20` | So one mistake can't fill the Problems panel |
| `emailens.preview.defaultClient` | `gmail-web` | Client the preview opens on |
| `emailens.preview.loadRemoteImages` | `false` | Loading an email's images fires its tracking pixels |
| `emailens.resolveStylesheetLinks` | `true` | Analyse linked local CSS, and report findings in it |

A project can set `clients`, `skip` and `include` in a `.emailensrc` or under an
`emailens` key in `package.json`. Those win over personal editor settings, so a
team's choices live in the repo next to the CI that enforces them.

## Hovers

Hover a CSS property and see where it lands: how many of the 21 clients support
it, which drop it, and which are partial *for the value you wrote*. Clients
whose caveat is about some other value are listed separately, because
`font-size` being partial in seven clients is about `rem`, not about the `14px`
under your cursor. The lookup you would otherwise make on caniemail, in the file
you are already in, and agreeing with the squiggles.

## Commands

- **Emailens: Open Preview to the Side** — also the icon in the editor title bar
- **Emailens: Lint This Email**
- **Emailens: Show Full Report** — per-client scores and the raw report, also on the status bar

## Development

```bash
bun install
bun run build      # esbuild bundle -> out/extension.js
bun run typecheck
bun test src/__tests__   # the report layer, against the real engine
```

Press <kbd>F5</kbd> in VS Code to launch an Extension Development Host.

`src/report.ts`, `src/fixes.ts`, `src/hover.ts`, `src/sharded.ts` and
`src/preview/content.ts` import no `vscode` API: they turn an engine report into
plain findings, edits, markup and file mappings, so they can be tested against
real emails without an editor. `src/extension.ts` maps
those onto diagnostics, code actions and a webview. The fix tests apply each
repair to real text and re-audit to prove the finding is gone; the preview tests
assert the sandbox, the CSP and the escaping.

## Related

- [`@emailens/engine`](https://github.com/emailens/engine) — the analysis engine
- [`@emailens/cli`](https://github.com/emailens/cli) — same checks in the terminal and CI
- [`@emailens/mcp`](https://github.com/emailens/mcp) — same checks for AI assistants
- [emailens.dev](https://emailens.dev) — hosted previews and real screenshots

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the architecture and how the pieces
are tested, and [ROADMAP.md](./ROADMAP.md) for what may come next.

```bash
bun install && bun test src/__tests__
```

## License

MIT — Copyright 2025 [Emailens](https://emailens.dev)

---

If this saved you from an Outlook surprise, [a star](https://github.com/emailens/vscode) helps other email developers find it.
