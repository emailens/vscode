# Changelog

## 0.1.0 — unreleased

First release. Requires `@emailens/engine` 0.10.4, and MJML support additionally requires `mjml` in your own workspace.

### Added

- **Linting as you type.** Every check `auditEmail()` runs — CSS compatibility across 21 clients, spam, accessibility, links, images, overflow, visual bugs, inbox preview, size, template variables — reported in the Problems panel on the characters that caused them. Audits are debounced 300ms and skipped when a content hash shows the text is unchanged, so saving or undoing whitespace costs nothing.

- **Partial support is reported on the values that break, not on the property.** caniemail rates `font-size` partial in Outlook because `rem` is dropped, and `background` partial because only the colour survives, so the engine used to underline `font-size: 14px` and `background: #ffffff` too. Engine 0.10.2 gates eight more properties on the value actually written, which takes 982 findings down to 387 across its own fixtures, and points each surviving finding at the declaration that caused it rather than at every declaration of that property. What is left in the Problems panel is what a client will really render differently.

- **An inline style underlines the declaration, not the attribute.** `style="margin:0;padding:0;font-size:1rem;color:#333"` underlined end to end says "something in here"; the squiggle sits on `font-size:1rem`, and a Quick Fix edits that. Where the same property is declared twice, each client is pointed at the one it actually breaks on.

- **A rule broken in twelve elements underlines twelve elements.** The engine records every occurrence of a finding, and each gets its own squiggle, capped by `emailens.maxOccurrencesPerRule` so one mistake can't fill the panel.

- **One underline per problem, not per client.** The engine reports per client because a score is per client; six clients failing one declaration would stack six identical squiggles, so they collapse into a single finding naming them — `transition — not supported in Gmail, Outlook (New) +6; partial support in Yahoo Mail +3` — at the worst severity present.

- **Per-client preview** (`Emailens: Open Preview to the Side`). Renders the email *transformed for a chosen client* rather than as the browser would show it: Gmail with `<style>` stripped, Outlook through the Word engine, Apple Mail through WebKit. Client picker, score chips worst-first, the client's own dark mode, re-rendering as you type without losing your scroll position.

- **Preview containment.** The email renders in a bare `sandbox` iframe — no scripts, no same-origin — under a content security policy of `default-src 'none'`. Remote images are **off by default**, because an email's images are also its tracking pixels and previewing a campaign should not tell the sender you opened it.

- **Quick Fixes** for what is mechanical: `http://` to `https://`, an empty `alt` on an image that has none, `lang` on `<html>`, a charset in `<head>`, `display:block` on an image. Where a repair needs judgement, the engine's snippet is offered to copy rather than applied; where the engine has no snippet, nothing is offered.

- **Support hovers.** Hover a CSS property for the caniemail lookup in place: how many of the 21 clients support it, which drop it, which are partial *for the value you wrote*, and which are partial only for values you did not. The last distinction is the point. caniemail rates `font-size` partial in seven clients because `rem` is dropped, so a hover that counted properties would say "partial in 7 clients" over a `font-size: 14px` the linter deliberately left alone, and the reader would have no way to tell which half to believe.

- **MJML templates.** An `.mjml` file is compiled before analysis and then linted and previewed like any other email. The compiler is resolved from the **workspace's** `node_modules`, never bundled: MJML installs 56MB of dependencies, more than this extension, a pinned copy would be the wrong version, and the output worth linting is the one your build actually produces. A workspace missing it gets one diagnostic naming the package to install.

  Quick Fixes and support hovers work in `.mjml` files, and the Quick Fix offers MJML's own snippet — the engine keeps a separate one per framework, and MJML's `word-break` fix is an `<mj-text>` attribute rather than a `<td>`.

  MJML's own validation notes are reported too, on the lines they belong to. It objects to `font-size="1rem"` because it wants px, and compiles it anyway; a template it merely disapproves of is still linted, and only one it cannot parse is reported as a failure. Positions are the one thing compiling costs: a finding is underlined only where its declaration occurs exactly once in the template, and everything else is reported against the file and labelled `(in the compiled output)`. Two candidates means guessing, and a wrong underline reads as a fact. Per-character positions need source maps out of the compile step ([engine#7](https://github.com/emailens/engine/issues/7)).

- **Emails split across files.** A local `<link rel="stylesheet">` is read and folded in before analysis, so linked CSS is actually checked — and a finding inside it is reported *in the stylesheet*, on its own line. Editing a stylesheet re-lints the emails that use it. A file with no `<html>` or `<body>` is treated as a fragment, and the checks that describe a whole email are suppressed for it.

- **Project configuration.** `clients`, `skip` and `include` can be set in a `.emailensrc` or under an `emailens` key in `package.json`, and win over personal editor settings — a team's choices belong in the repo, next to the CI enforcing them.

- **A rule links to its documentation.** Every finding caniemail documents carries its page as the diagnostic's code target, so clicking `border-radius` in the Problems panel opens the support table instead of sending you to a search box. 250 of the 255 features have one; the rules that are ours rather than caniemail's stay plain strings, because a link to a 404 is worse than no link ([#11](https://github.com/emailens/vscode/issues/11)).

- **A finding in a linked stylesheet says which email pulled it in.** Open `styles.css` on its own and the Problems panel was a list of email problems with no email in sight. It now carries a `relatedInformation` entry pointing back at the document that linked it.

  Occurrences are deliberately *not* collapsed into one diagnostic with the rest as related information, which is what [#11](https://github.com/emailens/vscode/issues/11) originally proposed. Each occurrence is independently fixable and wants its own lightbulb; merging them would take that away. Related information is for "caused by something over there", and the stylesheet case is the one that actually is.

- **`emailens.rules`: severity per rule.** Keyed by the code shown in the Problems panel — a CSS property (`border-radius`) or a rule id (`img-missing-alt`) — set to `error`, `warning`, `info` or `off`. `emailens.skip` takes out a whole category, which is too blunt for how people actually adopt a linter: a team that cannot fix every `info` today ends up switching accessibility off rather than demoting one rule ([#10](https://github.com/emailens/vscode/issues/10)).

  It belongs in `.emailensrc` as much as in settings, and `@emailens/cli` 0.4.3 reads the same keys — a rule demoted in the editor that still fails the build is the worst of both. Like every other field, the project file replaces rather than merges: a severity policy read half from the repo and half from someone's editor is one nobody can reason about.

  A severity that is not one of the four is named in the output channel and ignored, because a rule someone believes is off but is not is worse than no setting at all.

- **Fix all at once.** `Emailens: Fix All Problems`, and `source.fixAll.emailens` for `editor.codeActionsOnSave` — the affordance most people already have configured for their other linters. An email with fifteen `http://` links was fifteen lightbulbs, which is the point at which people stop clicking. Only the mechanical repairs: the copy-a-snippet ones need judgement, and fix-all must not become fix-all-plus-guesses in a file about to be sent ([#9](https://github.com/emailens/vscode/issues/9)).

  A `WorkspaceEdit` is rejected whole if two of its edits collide, and one `<img>` attracts three separate zero-width inserts at the same offset, so one of them lands and the rest stand down and are applied on the next pass — rather than taking an unrelated repair down with them.

- **A repair applied twice is a repair applied once.** `editor.codeActionsOnSave` runs the fix and the re-lint off the same save, so a repair can be handed a position from before the last edit. Each one now checks the text it is about to change and backs out if it no longer matches — without that, an `<html>` that had just gained a `lang` gained another, and `<html lang="en" lang="en">` is worse than the problem it was fixing.

- **Suppression comments.** `<!-- emailens-disable-next-line insecure-link -->`, `disable-line`, `disable-file`, and `disable`/`enable` blocks, with an optional ` -- reason`. Every linter people already use has this, and without one the only controls were "skip this whole category for the whole project" and "exclude this file" — so a single disagreement cost a class of checks. The escape hatch is what makes the remaining findings worth reading: a panel you cannot silence is one people stop looking at.

  Both comment spellings are understood, and the lightbulb writes the right one: an HTML comment inside a `<style>` block is a CSS syntax error, so a fix that inserted one would break the file it was meant to repair. Rules are tracked independently, so `disable a`, `disable b`, `enable a` leaves `b` off.

  Findings that describe the whole email have no line to point at, so only `emailens-disable-file` reaches them and that is what the lightbulb offers — a line-scoped comment that appeared to work and did nothing would be worse than no action at all. The same holds for most findings in a compiled template. `Emailens: Show Full Report` counts what was suppressed and names any directive that silenced nothing ([#8](https://github.com/emailens/vscode/issues/8)).

- **Status bar** showing the worst-scoring client, and `Emailens: Show Full Report` for per-client scores and the raw report.

- **Restricted Mode is handled explicitly.** Compiling a template runs the workspace's own `mjml`, which is code from the folder you just opened, so it does not run until the folder is trusted — the manifest declares `untrustedWorkspaces: limited` and says why. HTML emails are linted in Restricted Mode either way; they execute nothing. Granting trust re-lints the open files rather than waiting for you to touch them.

### Fixed

- **A partial whose comment mentioned `<html>` was linted as a whole email.** `isFragment` looked for the tag anywhere in the file, comments included, so a header partial explaining that it had no document wrapper was read as having one — and collected five findings about a missing `<head>`. Found by writing a sample partial and watching it happen.

- **A fragment no longer has to answer for the unsubscribe link or the postal address.** Those live in the footer, and a header partial is not the footer. `missing-unsubscribe` is an *error*, so every partial in a project carried the loudest severity available for something it could not fix. The README had described both as suppressed since before they were.

- **A stylesheet containing `</style>` corrupted the analysis.** CSS may legally hold that inside a string (`content: "</style>"`), and folding such a file into a `<style>` block ended the block early — everything after it parsed as markup, producing findings against elements the email does not have, at positions that no longer meant what the mapping said. Such a stylesheet is now left as its link.

- **The bundle threw on load, so the extension did nothing.** `css-tree`'s ESM build calls `createRequire(import.meta.url)` to read its own data files; bundled to CommonJS that is `undefined`, and the module died before `activate()` ran. Caught by the integration suite on its first run — unit tests import the sources directly and never load the bundle. `build.mjs` now resolves such packages to their CommonJS build.

### Fixed

- **A document the linter skips now says so.** Past the engine's 2MB limit the extension cleared the diagnostics and set a status-bar item, which reads as "nothing wrong" to anyone looking at the Problems panel. It leaves an explanation there instead. This matters more with MJML, where a 190KB template compiles to 2.2MB of tables — the source passes the size check and the output does not.

- **A slow lint can no longer overwrite a newer one.** Linting is asynchronous — a stylesheet read from disk, a template through a compiler that takes hundreds of milliseconds — and typing starts a new one every 300ms. Two could be in flight, and the older finishing last published diagnostics for text no longer on screen. Each run now checks it is still the newest before writing.

### Known limits

- MJML findings carry a position only where the declaration is unambiguous in the source; the rest are reported against the file ([engine#7](https://github.com/emailens/engine/issues/7)).
- Maizzle 6 templates are Vue single-file components, and React Email templates are JavaScript. Neither is compiled yet — lint the built output.
- Handlebars, Liquid and similar includes (`{{> header }}`, `{% include %}`) are not resolved: the extension does not guess at your template engine.
