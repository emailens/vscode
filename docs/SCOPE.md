# `emailens/vscode` — scope & brainstorm

**Status:** the original scoping document, kept as written for its reasoning.
It is **not** a status page — M0 and M1 have since shipped, and
[ROADMAP.md](../ROADMAP.md) tracks what is done and what is being considered.
**Date:** 2026-08-22
**Inputs reviewed:** `@emailens/engine` v0.10.1, `@emailens/cli` v0.4.0, `@emailens/mcp` v0.5.0, `emailens/action`, emailens.dev (public docs referenced from the READMEs).

---

## 1. TL;DR — the recommendation

Ship **"Emailens — the rendering linter for email, in your editor"**: a VS Code extension that
**bundles `@emailens/engine` in-process** and gives email developers three things the rest of the
stack cannot give them at write time:

1. **Diagnostics as you type** — squiggles in the Problems panel from `auditEmail()`, per email client.
2. **A live multi-client preview** — a webview driven by `transformForClient()` + `simulateDarkMode()`,
   no browser, no account, no network.
3. **One-keystroke fixes** — Code Actions from `getCodeFix()`, escalating to `generateFixPrompt()` /
   `generateAiFix()` for structural problems.

Everything else (screenshots, share links, deliverability DNS, AI fixes with a hosted key) is an
**optional upgrade layer** behind the existing `EMAILENS_API_KEY`, off by default.

The single biggest engineering decision is **not** which features to build — it is
**where issues point in the source file**. The engine today returns issues with no reliable source
position (§6.1). Solve that first or the extension degrades into "a preview pane with a score badge."

---

## 2. Where the extension fits in the stack

| Surface | Moment of use | Consumer | State today |
|---|---|---|---|
| `@emailens/engine` | library call | your code | v0.10.1, 10 analyzers, 21 clients |
| `@emailens/cli` | terminal / pre-commit | human, CI | v0.4.0, `lint/analyze/preview/export/fix/clients` |
| `emailens/action` | pull request | reviewer | composite action, score threshold gate |
| `@emailens/mcp` | agent conversation | Claude/Cursor/etc | v0.5.0, 6 local + 2 hosted tools |
| emailens.dev | paste-and-check, sharing | anyone, incl. non-devs | hosted, API keys, plans |
| **`emailens/vscode`** | **keystroke → save** | **the person writing the email** | **empty repo (GitHub demo scaffold)** |

The stack currently covers *after you wrote it* (CLI), *after you pushed it* (Action), *while you're
asking an AI about it* (MCP), and *when you have no project at all* (web). The **inner loop is the
hole**: today an email developer writes HTML, alt-tabs to a terminal, runs `emailens lint`, reads
client names, alt-tabs back, guesses which line the warning meant. The extension closes that loop.

Strategic bonus: the extension is the cheapest distribution channel emailens has. Marketplace search
for "email" is browsed by exactly the target user, install is one click, and every install is a
recurring impression for emailens.dev (screenshots/share upsell) and for the MCP server.

---

## 3. Who it's for

| Persona | What they open VS Code with | What they need from us |
|---|---|---|
| **Email dev at an agency** | hand-written table HTML, ESP merge tags | per-client errors, Outlook fallbacks, merge-tag lint |
| **Product engineer** | React Email `.tsx` in a Next.js repo | "will this survive Gmail?" without learning email CSS |
| **Design-system / marketing eng** | MJML or Maizzle sources | compile + audit in one loop, dark-mode check |
| **AI-assisted dev** | Cursor/VS Code + Copilot/Claude | the same checks exposed to the model, not just to the human |

Primary target for v1: the first two. They are the ones for whom "Outlook renders it in Word" is a
weekly surprise.

---

## 4. Jobs to be done (ranked)

1. *Tell me, while I type, which clients this breaks in — and how badly.*
2. *Show me what it will actually look like in Outlook / Gmail / dark mode, without leaving the editor.*
3. *Fix the mechanical stuff for me (the `border-radius` → VML, the missing `alt`, the `#fff` on a gradient).*
4. *Stop me from shipping something over Gmail's 102 KB clip limit or with an unresolved `{{first_name}}`.*
5. *Show me whether my last edit made things better or worse.* (diff vs. `HEAD` / vs. last audit)
6. *Let my AI assistant see the same report I see.* (LM tool / chat participant)
7. *When I need pixel truth, get me real screenshots.* (hosted, paid)

---

## 5. Feature inventory by milestone

Effort is rough dev-days for one experienced extension author, excluding review.

### M0 — walking skeleton (~4 d)

| # | Feature | Engine API | Notes |
|---|---|---|---|
| 0.1 | Activation on `html`/`htm`, `.mjml`, `.tsx`/`.jsx` under a configured glob | — | `onLanguage` + workspace-glob gate so we don't wake on every React file |
| 0.2 | Debounced audit on change + audit on save | `createSession().audit()` | 300–500 ms idle debounce; content-hash cache |
| 0.3 | Diagnostics in Problems panel | `AuditReport` → `vscode.Diagnostic[]` | needs §6.1 positions; ships file-level until then |
| 0.4 | Status bar: worst-client score, click → detail | `compatibility.scores` | e.g. `✉ 62 · outlook-windows` |
| 0.5 | Output channel + `Emailens: Show Report` command | — | raw JSON for bug reports |
| 0.6 | Perf benchmark harness on the engine fixtures | — | establishes the typing budget before we build on it |

### M1 — v0.1.0, first marketplace release (~8 d)

| # | Feature | Engine API | Notes |
|---|---|---|---|
| 1.1 | **Preview webview**, side-by-side, live | `transformForClient(clientId)` | sandboxed `<iframe srcdoc>`, one client at a time |
| 1.2 | Client picker (21 clients, grouped webmail/desktop/mobile) | `EMAIL_CLIENTS` | remembers per-workspace selection |
| 1.3 | Dark-mode toggle | `simulateDarkMode(html, clientId)` | disabled for `thunderbird`, `outlook-windows*` |
| 1.4 | Score panel per client with error/warning counts | `generateCompatibilityScore` | click a client → filters diagnostics |
| 1.5 | Quick Fixes for CSS warnings | `getCodeFix(property, clientId, framework)` | `CodeFix.before/after` → `WorkspaceEdit`; only when the `before` text is found verbatim |
| 1.6 | Hovers on flagged properties: support matrix for that property | `CSS_SUPPORT` | "supported in 14/21, breaks in Outlook Classic" |
| 1.7 | Settings surface (§8) + `.emailensrc` / `package.json#emailens` workspace config | — | mirror the CLI's `--skip`, `--clients`, `--format` |
| 1.8 | Marketplace assets: icon, animated GIF of squiggle→fix, README | — | reuse `docs/lint-demo.png` styling for brand consistency |

### M2 — v0.2.0, depth (~8 d)

| # | Feature | Engine API | Notes |
|---|---|---|---|
| 2.1 | **Issues tree view** grouped by client / by category / by file | `AuditReport` | the Problems panel can't express "per client"; a tree can |
| 2.2 | Workspace-wide lint command (glob) | same | matches `emailens lint 'emails/**'`; results into the tree |
| 2.3 | **Diff view**: current buffer vs. `HEAD` (or vs. last saved audit) | `diffResults()` | "+8 gmail-web, −12 outlook-windows, 2 introduced" |
| 2.4 | Inbox preview strip: subject/preheader truncation per client | `extractInboxPreview()` | the highest-delight, lowest-cost widget in the whole list |
| 2.5 | Size gauge with Gmail 102 KB clip warning | `checkSize()` | live byte counter in the status bar |
| 2.6 | MJML / Maizzle / React Email compile pipeline | `@emailens/engine/compile` | see §6.3 — resolve compilers from the **workspace**, not from us |
| 2.7 | Plain-text companion preview | `toPlainText()` | tab in the preview webview |
| 2.8 | "Copy fix prompt" command | `generateFixPrompt()` | dumps a ready prompt to clipboard for any AI assistant — zero API keys |

### M3 — v1.0, the paid/agent edge (~7 d)

| # | Feature | Source | Notes |
|---|---|---|---|
| 3.1 | AI fix command (BYO `ANTHROPIC_API_KEY` via SecretStorage) | `generateAiFix()` | show `estimateAiFixTokens()` first; diff-preview the result, never blind-write |
| 3.2 | **Use the editor's own model instead of a key** | `vscode.lm` + `AI_FIX_SYSTEM_PROMPT` | Copilot subscribers get AI fixes with no key at all — big differentiator |
| 3.3 | Real screenshots | hosted `POST /api/preview` with `EMAILENS_API_KEY` | free tier 30/day; the natural upsell moment |
| 3.4 | Share preview link | hosted | Dev plan; "send this to your designer" button |
| 3.5 | Deliverability check for domains found in the document | `@emailens/engine/server` `checkDeliverability()` | Node-only, network — explicit command, never automatic |
| 3.6 | **Language Model Tool** (`audit_email`) + chat participant `@emailens` | `vscode.lm.registerTool` | mirrors the MCP tool surface into Copilot Chat / Cursor |
| 3.7 | Sign-in flow for API key (`vscode.authentication` or plain SecretStorage prompt) | emailens.dev | keep it a single "Paste API key" until volume justifies OAuth |

### Deliberately out of scope for v1

- A WYSIWYG email builder. Not our slot; the engine "reads only."
- Sending test emails / seed lists. Different product, different infra.
- Our own CSS inliner (README already points at `juice`).
- ESP-specific deploy integrations (Mailchimp/Klaviyo/Braze push). Interesting v2 wedge, big surface.
- Real device rendering in-editor. That's what hosted screenshots are for.

---

## 6. The hard parts (read this section before estimating anything)

### 6.1 Source positions — the blocking gap

What the engine returns today:

- `CSSWarning` has optional `line?: number` and `selector?: string`. `line` is populated **only** for
  declarations parsed out of `<style>` blocks (`analyze.ts` uses `css-tree` with `positions: true`),
  and it is **relative to the CSS text of that block**, not to the document.
- Inline `style="…"` attributes — the majority of real email CSS — carry **no** position.
- `SpamIssue`, `LinkIssue`, `AccessibilityIssue`, `ImageIssue`, `SizeIssue`, `TemplateIssue`,
  `OverflowIssue`, `VisualIssue` all extend `BaseIssue { rule, severity, message }` — no position at all.

Three ways out, in order of preference:

1. **Fix it upstream in the engine (recommended).** Add an optional `loc?: { line; column; endLine; endColumn; offset; length }`
   to `BaseIssue`, resolved against the *original* HTML string. Mechanically this is available:
   the analyzers already run over a Cheerio DOM, and Cheerio/parse5 can be asked for
   `sourceCodeLocationInfo`; the `<style>` case only needs the block's start offset added to the
   css-tree line. This is a contained change with broad payoff — the CLI can print `file:line:col`
   (every other linter does), the Action can post inline PR annotations, and the MCP tools can tell
   an agent *where* to edit. **The extension should not be the only justification; pitch it as an
   engine feature and let three consumers benefit.**
2. **Extension-side resolver (interim, ship in M0).** Given `selector`, `property`, or `fix.before`,
   search the document text for the first plausible match and build a range; fall back to the whole
   file. Good enough for `border-radius` and `alt` attributes; wrong often enough on repeated markup
   that it must be clearly interim.
3. **File-level diagnostics only.** Everything on line 1. Honest, ugly, and a real product for the
   preview-plus-score use case — acceptable for a private preview build, not for 1.0.

**Recommendation:** tracked upstream in [emailens/engine#14](https://github.com/emailens/engine/issues/14). Ship (2) in M0, cut over to (1) when it lands and
make it the engine peer-dependency floor for extension v0.2.

### 6.2 Compiled formats break the mapping again

For `.tsx` / `.mjml` / Maizzle, the engine compiles to HTML and lints the HTML. Even with §6.1 solved,
positions point into *compiled* HTML that the user cannot see. This is already on the engine roadmap
("MJML / Maizzle source-level linting", blocked on upstream source maps).

Pragmatic v1 answer:
- Diagnostics for compiled formats attach to the **file**, plus a "Show compiled HTML" command that
  opens the compiled output in an untitled document where the real positions *do* work.
- The preview webview is fully useful for these formats regardless — it needs no positions.
- Set expectations in the README rather than shipping wrong squiggles.

### 6.3 Compiler dependencies cannot be bundled

`@emailens/engine/compile` needs, per format: `sucrase` + `react` + `@react-email/components` +
`@react-email/render` (JSX), `mjml`, `@maizzle/framework`. The default JSX sandbox is `isolated-vm`,
a **native addon** — it is compiled against a specific Node ABI and will not reliably load in the
Electron-based extension host. Do not bundle it.

Resolution strategy, in order (mirrors how the ESLint and Prettier extensions behave):

1. Resolve `mjml` / `@maizzle/framework` / react-email from the **workspace's `node_modules`**.
   If present, run the compile in a **child process using the workspace's own Node**, not in the
   extension host — that also sidesteps the sandbox question entirely (their code, their process).
2. If the workspace has `@emailens/cli` installed, shell out to it (`emailens lint --json`,
   `emailens preview --json`) and consume the JSON. Same output the CI produces, zero drift.
3. If neither, offer a one-click "install `@emailens/cli` in this workspace" and, until then,
   HTML-only mode with a clear status-bar state.

Note for the JSX path specifically: `compileReactEmail(source, { sandbox: "vm" })` avoids the native
addon, and its weaker isolation is defensible here — it is the user's own file, executing on the
user's own machine, which is exactly the CLI's threat model. Never do this on hosted infrastructure.

### 6.4 Performance budget

Every keystroke potentially triggers: parse (cheerio) → 10 analyzers → optionally 21 client transforms.
`createSession()` exists precisely to share one DOM parse across analyzers, so use it and never call
the standalone `auditEmail()` in the hot path. Rules:

- Debounce 300–500 ms; cancel in-flight work on new input (`CancellationToken`).
- Cache by SHA of the document text; a no-op edit must cost nothing.
- **Transform only the currently-previewed client**, never all 21, on the typing path.
- Move analysis to a worker (`node:worker_threads`) if the M0 benchmark shows > ~50 ms on the
  engine's own `cerberus-newsletter.html` fixture; skip the worker if it doesn't.
- Respect `MAX_HTML_SIZE`; the engine throws above it — catch and degrade to a status-bar notice.

### 6.5 Rendering untrusted HTML in a webview

The previewed HTML is arbitrary content, sometimes from an ESP, sometimes with tracking pixels.

- Render inside a **sandboxed `<iframe srcdoc>`** (`sandbox` with no `allow-scripts`, no `allow-same-origin`).
- Webview CSP: no remote scripts; `img-src` remote is a deliberate choice (emails have remote images) —
  gate it behind a "load remote images" toggle, default **off**, so previewing doesn't fire tracking
  pixels or leak the user's IP to a marketing platform. This is a privacy feature worth advertising.
- No `enableScripts` in the inner frame; the outer webview UI script is ours only.

### 6.6 Web extension (vscode.dev / github.dev) — a cheap win

The engine's main entry imports **no Node builtins** (`node:dns`/`node:child_process` live behind the
separate `/server` entry; `node:path` only in `/compile`). Deps are `cheerio` + `css-tree`, both
browser-bundleable. So the **lint + preview + quick-fix core can run as a web extension** with the
compile/screenshot/deliverability features feature-detected off. That means emailens works on
github.dev over a repo of email templates with zero install. Worth validating in M1 with a
`browser` entry point in `package.json`; don't let it distort the architecture if it fights back.

---

## 7. Architecture sketch

```
emailens/vscode
├─ src/
│  ├─ extension.ts            activation, disposables, feature flags
│  ├─ engine/
│  │   ├─ runner.ts           debounce + hash cache + cancellation
│  │   ├─ session.ts          createSession wrapper, per-document
│  │   ├─ compile.ts          workspace-resolved compilers (child process)
│  │   └─ locate.ts           issue → vscode.Range (interim resolver, §6.1)
│  ├─ diagnostics.ts          AuditReport → DiagnosticCollection
│  ├─ codeActions.ts          getCodeFix → WorkspaceEdit; "copy fix prompt"
│  ├─ hover.ts                CSS_SUPPORT matrix on hover
│  ├─ preview/
│  │   ├─ panel.ts            webview lifecycle, retainContextWhenHidden
│  │   ├─ protocol.ts         typed postMessage contract
│  │   └─ ui/                 client picker, dark toggle, score chips, inbox strip
│  ├─ tree.ts                 issues by client / category
│  ├─ hosted/
│  │   ├─ client.ts           fetch wrapper (mirror mcp/src/hosted.ts semantics)
│  │   └─ auth.ts             SecretStorage for EMAILENS_API_KEY
│  └─ lm/                     Language Model Tool + chat participant
└─ media/                     webview assets (no CDN, CSP-safe)
```

**Decisions worth locking early**

| Decision | Recommendation | Why |
|---|---|---|
| Engine in-process vs. shell out to CLI | **In-process by default**, CLI fallback when the workspace pins its own version | latency; a subprocess per keystroke is not viable |
| Bundle the engine or peer-depend | **Bundle** a known-good version; add a setting to prefer the workspace copy | users get a working extension with no install; teams can pin |
| Own the webview UI or reuse `cli/src/output/html-report.ts` | **Extract the shared report UI** into the CLI's HTML report and reuse the visual language | one design, two surfaces; avoids brand drift |
| Bundler | esbuild (or tsup, matching the sibling repos) | sibling repos already use tsup; keep the toolchain identical |
| Tests | `@vscode/test-cli` + unit tests on pure modules | pure `locate.ts`/`diagnostics.ts` should be testable without VS Code |
| Publishing | `vsce` **and** `ovsx` (Open VSX) from CI | Cursor/Windsurf/VSCodium users are a meaningful slice of this audience |
| Versioning | independent semver; declare a minimum `@emailens/engine` | the extension will need engine features (§6.1) before the engine hits 1.0 |

---

## 8. Contribution surface (draft)

**Commands** (`emailens.*`)

| Command | Title |
|---|---|
| `emailens.preview` | Emailens: Open Preview to the Side |
| `emailens.lintWorkspace` | Emailens: Lint All Emails |
| `emailens.selectClient` | Emailens: Select Email Client |
| `emailens.toggleDarkMode` | Emailens: Toggle Dark Mode Simulation |
| `emailens.showCompiled` | Emailens: Show Compiled HTML |
| `emailens.copyFixPrompt` | Emailens: Copy AI Fix Prompt |
| `emailens.aiFix` | Emailens: Fix With AI… |
| `emailens.diffAgainstHead` | Emailens: Compare Scores With Git HEAD |
| `emailens.captureScreenshots` | Emailens: Capture Real Screenshots (requires API key) |
| `emailens.sharePreview` | Emailens: Create Share Link (requires API key) |
| `emailens.checkDeliverability` | Emailens: Check Domain Deliverability |
| `emailens.setApiKey` | Emailens: Set API Key |

**Settings** (`emailens.*`)

| Setting | Default | Notes |
|---|---|---|
| `enable` | `true` | |
| `include` | `["**/*.html", "**/emails/**/*.{tsx,jsx,mjml}"]` | keeps us out of unrelated React files |
| `run` | `"onType"` \| `"onSave"` | ESLint-extension convention |
| `clients` | `[]` (all) | mirrors CLI `--clients` |
| `skip` | `[]` | mirrors CLI `--skip` |
| `severityOverrides` | `{}` | e.g. downgrade `spam` to info per-team |
| `failOnWarning` equivalents | — | not a thing in an editor; CI keeps them |
| `preview.loadRemoteImages` | `false` | privacy (§6.5) |
| `preview.defaultClient` | `"gmail-web"` | |
| `engine.preferWorkspaceVersion` | `true` | reproducibility with CI |
| `ai.provider` | `"none"` \| `"copilot"` \| `"anthropic"` | §M3 |
| `telemetry` | follows `telemetry.telemetryLevel` | never a separate opt-in nag |

**Contexts / menus:** editor title bar preview icon for matched files, right-click "Lint email",
Problems-panel Quick Fix, `emailens.hasApiKey` context key to hide the hosted commands.

---

## 9. Market check

Marketplace already has HTML-email preview extensions (e.g. [HTML Email Preview](https://marketplace.visualstudio.com/items?itemName=H501Cloud.html-email-preview),
[Email Editing Tools by Spotmar](https://marketplace.visualstudio.com/items?itemName=Spotmar.email-editing-tools-by-spotmar),
[Email Viewer](https://marketplace.visualstudio.com/items?itemName=TomasHubelbauer.email-viewer)) and format-specific
tooling (MJML). They are **preview panes** — they render your HTML in a Chromium webview, which is the
one environment no email client uses. Some are unmaintained ([email-preview](https://github.com/daniel-lerch/email-preview) is discontinued).

Nobody in that set does **per-client CSS transformation + scoring + fixes** — that is exactly the
`@emailens/engine` moat, and it transfers to the editor unchanged. Positioning line for the
marketplace page: *"Every other email preview shows you Chrome. This one shows you Outlook."*

Litmus/Email on Acid have no editor product in this slot; their model requires a round trip to their
render farm, which is structurally incompatible with typing-speed feedback.

---

## 10. Success metrics

- **Activation health:** median audit latency on type < 50 ms p50 / < 200 ms p95 (M0 benchmark sets the real target).
- **Adoption:** installs, and the ratio of installs to `emailens.preview` invocations (a preview-less install is a lapsed user).
- **Value proof:** count of applied Quick Fixes per active user per week. This is the number that says the extension *changed the email*, not just described it.
- **Funnel:** hosted-feature prompts shown → API keys set. The extension should be the largest single source of new emailens.dev signups within two quarters.
- All telemetry opt-in via the standard VS Code telemetry setting, and **never** send email HTML.

---

## 11. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| [engine#14](https://github.com/emailens/engine/issues/14) never lands → squiggles land on wrong lines | **high** | ship interim resolver, be explicit in README, keep file-level fallback honest |
| Compiled-format users (React Email is the growth segment) get a worse experience | high | invest in "Show compiled HTML" + preview quality; be loud that HTML positions ≠ TSX positions |
| Typing-path perf on big templates | medium | budget in §6.4, worker escape hatch, hard `MAX_HTML_SIZE` guard |
| Native `isolated-vm` in the extension host | medium | never bundle; workspace child process (§6.3) |
| Engine version drift between extension, workspace CLI, and CI | medium | `engine.preferWorkspaceVersion`, surface the resolved version in the status bar tooltip |
| Marketplace publisher/brand setup (icon, verified publisher, Open VSX) is a long pole | low | start the publisher paperwork in M0, not M3 |
| Scope creep into a builder/WYSIWYG | low | §5 "out of scope" is the contract |

---

## 12. Suggested sequencing

```
M0 walking skeleton      ~4 d   private VSIX, dogfood internally
   └─ engine#14: source positions on BaseIssue             ← filed; it has lead time
M1 v0.1.0 marketplace    ~8 d   preview + diagnostics + quick fixes, HTML only
M2 v0.2.0                ~8 d   tree view, diff, compile formats, inbox strip
M3 v1.0.0                ~7 d   AI fixes (Copilot LM first), hosted screenshots/share, LM tool
```

Roughly **five to six weeks** of focused work to 1.0, front-loaded with an upstream engine dependency
that should be filed immediately.

---

## 13. Open questions for the team

1. **Engine positions:** [engine#14](https://github.com/emailens/engine/issues/14) is filed — who picks it up, and does it gate extension v0.2?
2. **Repo hygiene:** this repo still contains the GitHub demo scaffold (`index.html`, demo `package.json`,
   auto-assign/proof-html workflows). Clear it as part of M0?
3. **Publisher identity:** is there an existing `emailens` Marketplace publisher, and do we want Open VSX from day one?
4. **Free/paid line:** should real screenshots be the only paid surface in the editor, or should AI fix
   with an emailens-hosted key also sit behind a plan?
5. **Naming:** `Emailens` vs `Emailens: Email Rendering Linter` for the marketplace display name — the
   second wins search, the first wins brand.
6. **Cursor/Windsurf:** worth first-class testing, or best-effort? It affects whether we lean on `vscode.lm`
   (Copilot-specific) for AI fixes in M3.
7. **Do we want the extension to bundle the MCP server** so `@emailens` works in Copilot Chat without a
   separate MCP install? (VS Code can contribute MCP servers from an extension — cheap reuse of `emailens/mcp`.)

---

## Appendix A — engine APIs the extension will call

```ts
import {
  createSession,          // per-document, shares one DOM parse across analyzers
  EMAIL_CLIENTS,          // client picker
  transformForClient,     // preview (via session)
  simulateDarkMode,       // dark-mode toggle (via session)
  getCodeFix,             // Quick Fix: CodeFix { before, after, language, description }
  getSuggestion,          // hover text
  CSS_SUPPORT,            // hover: per-client support matrix
  diffResults,            // "compare with HEAD"
  generateFixPrompt,      // "copy AI fix prompt" — no key needed
  generateAiFix,          // AI fix with any provider callback
  AI_FIX_SYSTEM_PROMPT,   // system prompt for vscode.lm path
  estimateAiFixTokens,    // show cost before the call
  toPlainText,            // plain-text tab
  MAX_HTML_SIZE,          // guard
} from "@emailens/engine";

import { compile, detectFormat } from "@emailens/engine/compile";  // workspace child process
import { checkDeliverability } from "@emailens/engine/server";      // Node-only, explicit command
```

`AuditReport` fields that map to diagnostics: `compatibility.{warnings,scores}`, `spam`, `links`,
`accessibility`, `images`, `inboxPreview`, `size`, `templateVariables`, `overflow`, `visual` —
the same ten the CLI's `lint` flattens, so the extension and CI can agree issue-for-issue.

## Appendix B — parity table with `@emailens/cli`

| CLI command | Editor equivalent |
|---|---|
| `emailens lint` | diagnostics + `emailens.lintWorkspace` |
| `emailens analyze` | score panel / status bar |
| `emailens preview` | preview webview (+ hosted screenshots) |
| `emailens export` | *not ported* — CI/reporting concern |
| `emailens fix` | Quick Fixes + `emailens.aiFix` |
| `emailens clients` | client picker |

Keeping this table true is the cheapest way to guarantee that "clean in my editor" means
"green in CI."
