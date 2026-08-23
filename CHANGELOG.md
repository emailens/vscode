# Changelog

## 0.1.0 — unreleased

First release. Requires `@emailens/engine` 0.10.2.

### Added

- **Linting as you type.** Every check `auditEmail()` runs — CSS compatibility across 21 clients, spam, accessibility, links, images, overflow, visual bugs, inbox preview, size, template variables — reported in the Problems panel on the characters that caused them. Audits are debounced 300ms and skipped when a content hash shows the text is unchanged, so saving or undoing whitespace costs nothing.

- **Partial support is reported on the values that break, not on the property.** caniemail rates `font-size` partial in Outlook because `rem` is dropped, and `background` partial because only the colour survives, so the engine used to underline `font-size: 14px` and `background: #ffffff` too. Engine 0.10.2 gates eight more properties on the value actually written, which takes 982 findings down to 387 across its own fixtures, and points each surviving finding at the declaration that caused it rather than at every declaration of that property. What is left in the Problems panel is what a client will really render differently.

- **A rule broken in twelve elements underlines twelve elements.** The engine records every occurrence of a finding, and each gets its own squiggle, capped by `emailens.maxOccurrencesPerRule` so one mistake can't fill the panel.

- **One underline per problem, not per client.** The engine reports per client because a score is per client; six clients failing one declaration would stack six identical squiggles, so they collapse into a single finding naming them — `transition — not supported in Gmail, Outlook (New) +6; partial support in Yahoo Mail +3` — at the worst severity present.

- **Per-client preview** (`Emailens: Open Preview to the Side`). Renders the email *transformed for a chosen client* rather than as the browser would show it: Gmail with `<style>` stripped, Outlook through the Word engine, Apple Mail through WebKit. Client picker, score chips worst-first, the client's own dark mode, re-rendering as you type without losing your scroll position.

- **Preview containment.** The email renders in a bare `sandbox` iframe — no scripts, no same-origin — under a content security policy of `default-src 'none'`. Remote images are **off by default**, because an email's images are also its tracking pixels and previewing a campaign should not tell the sender you opened it.

- **Quick Fixes** for what is mechanical: `http://` to `https://`, an empty `alt` on an image that has none, `lang` on `<html>`, a charset in `<head>`, `display:block` on an image. Where a repair needs judgement, the engine's snippet is offered to copy rather than applied; where the engine has no snippet, nothing is offered.

- **Support hovers.** Hover a CSS property for the caniemail lookup in place: how many of the 21 clients support it, which drop it, which are partial *for the value you wrote*, and which are partial only for values you did not. The last distinction is the point. caniemail rates `font-size` partial in seven clients because `rem` is dropped, so a hover that counted properties would say "partial in 7 clients" over a `font-size: 14px` the linter deliberately left alone, and the reader would have no way to tell which half to believe.

- **MJML and Maizzle templates.** An `.mjml` file, or a `.html` file with Maizzle front matter, is compiled before analysis and then linted and previewed like any other email. The compiler is resolved from the **workspace's** `node_modules`, never bundled: MJML alone is larger than this extension, a pinned copy would be the wrong version, and the output worth linting is the one your build actually produces. Maizzle is given your project as its working directory, so `<extends>` and `<include>` resolve against your real layouts — unlike the engine's own Maizzle compiler, which refuses those directives because it serves a hosted API where the input belongs to a stranger. A workspace missing the compiler gets one diagnostic naming the package to install; a template that will not compile gets the compiler's own error, on the line it blamed.

  Positions are the one thing compiling costs. A finding is underlined only where its declaration occurs exactly once in the template; everything else is reported against the file and labelled `(in the compiled output)`. Two candidates means guessing, and a wrong underline reads as a fact. Per-character positions need source maps out of the compile step ([engine#7](https://github.com/emailens/engine/issues/7)).

- **Emails split across files.** A local `<link rel="stylesheet">` is read and folded in before analysis, so linked CSS is actually checked — and a finding inside it is reported *in the stylesheet*, on its own line. Editing a stylesheet re-lints the emails that use it. A file with no `<html>` or `<body>` is treated as a fragment, and the checks that describe a whole email are suppressed for it.

- **Project configuration.** `clients`, `skip` and `include` can be set in a `.emailensrc` or under an `emailens` key in `package.json`, and win over personal editor settings — a team's choices belong in the repo, next to the CI enforcing them.

- **Status bar** showing the worst-scoring client, and `Emailens: Show Full Report` for per-client scores and the raw report.

### Fixed

- **A stylesheet containing `</style>` corrupted the analysis.** CSS may legally hold that inside a string (`content: "</style>"`), and folding such a file into a `<style>` block ended the block early — everything after it parsed as markup, producing findings against elements the email does not have, at positions that no longer meant what the mapping said. Such a stylesheet is now left as its link.

- **The bundle threw on load, so the extension did nothing.** `css-tree`'s ESM build calls `createRequire(import.meta.url)` to read its own data files; bundled to CommonJS that is `undefined`, and the module died before `activate()` ran. Caught by the integration suite on its first run — unit tests import the sources directly and never load the bundle. `build.mjs` now resolves such packages to their CommonJS build.

### Known limits

- MJML and Maizzle findings carry a position only where the declaration is unambiguous in the source; the rest are reported against the file ([engine#7](https://github.com/emailens/engine/issues/7)).
- React Email templates are JavaScript, and compiling one means executing it. That wants an explicit decision about sandboxing rather than a quiet `import()` on every keystroke, so it is not supported yet — lint the built output.
- Handlebars, Liquid and similar includes (`{{> header }}`, `{% include %}`) are not resolved: the extension does not guess at your template engine.
- An inline style anchors on the whole `style="…"` attribute rather than the individual declaration.
