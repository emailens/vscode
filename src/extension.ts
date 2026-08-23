import * as vscode from "vscode";
import { auditEmail, EMAIL_CLIENTS, MAX_HTML_SIZE } from "@emailens/engine";
import type { AuditOptions, AuditReport } from "@emailens/engine";
import { toFindings, worstClient, type Finding } from "./report";
import { featureUrl } from "@emailens/engine";
import * as preview from "./preview/panel";
import { repairFor, snippetFor, type Edit } from "./fixes";
import { declarationAt, supportMarkdown } from "./hover";
import { compileInWorkspace, formatOf, locateInSource, type Format } from "./compile";
import {
  commentSyntaxAt,
  disableComment,
  fileComment,
  suppressionsIn,
  type Suppressions,
} from "./suppress";
import {
  findStylesheetLinks,
  inlineStylesheets,
  isDocumentLevelRule,
  isFragment,
  originOf,
  FRAGMENT_SKIP,
  type Segment,
} from "./sharded";
import {
  mergeConfig,
  overriddenFields,
  parseProjectConfig,
  parseRules,
  type EditorConfig,
  type ProjectConfig,
} from "./workspace-config";

/** How long the document must sit still before we re-lint it. */
const DEBOUNCE_MS = 300;

let diagnostics: vscode.DiagnosticCollection;
let status: vscode.StatusBarItem;
let output: vscode.OutputChannel;

/** Last report per document, so commands don't have to re-run the audit. */
const reports = new Map<string, AuditReport>();
/**
 * The HTML actually analysed for a document, when that is not the document's
 * own text — the compiled output of an MJML or Maizzle source. The preview
 * renders this rather than the template, and an entry is absent while a
 * template does not compile.
 */
const compiled = new Map<string, string>();
/** The compiler's own complaints about a template it compiled anyway. */
const compileNotes = new Map<string, vscode.Diagnostic[]>();
/** Content hash per document, so an edit that changes nothing costs nothing. */
const hashes = new Map<string, string>();
/**
 * A counter per document, bumped whenever a lint starts.
 *
 * Linting is asynchronous — a stylesheet is read from disk, an MJML template
 * goes through a compiler that takes hundreds of milliseconds — and typing
 * starts a new one every 300ms. Two can be in flight, and the older one can
 * finish last and publish diagnostics for text that is no longer on screen.
 * Each run checks that it is still the newest before it writes anything.
 */
/**
 * Where the language-scoped providers attach.
 *
 * `.mjml` needs its own entry, and the pattern rather than a language id.
 * VS Code ships no MJML language, so the file arrives as `plaintext` or `xml`
 * depending on what else is installed, and `{ language: "mjml" }` matches only
 * for the subset of users who have a third-party MJML extension. `shouldLint`
 * has keyed off the extension since MJML support landed; these were still
 * keyed off `html`, so Quick Fixes and hovers silently did not exist in the
 * files the feature was built for.
 */
/**
 * `source.fixAll.emailens`, which is what `editor.codeActionsOnSave` names.
 *
 * The affordance most people already have configured for their other linters,
 * and the reason a repair they never have to click is worth several they do:
 * an email with fifteen `http://` links is fifteen lightbulbs otherwise.
 */
const FIX_ALL = vscode.CodeActionKind.SourceFixAll.append("emailens");

const EMAIL_DOCUMENTS: vscode.DocumentSelector = [
  { language: "html" },
  { pattern: "**/*.mjml" },
];

const generations = new Map<string, number>();
const timers = new Map<string, NodeJS.Timeout>();
/** Which files each document has published diagnostics onto (its stylesheets). */
const published = new Map<string, string[]>();
/** What each document's own directives silenced, for the report. */
const suppressed = new Map<
  string,
  { silenced: number; stale: ReturnType<Suppressions["unused"]> }
>();

export function activate(context: vscode.ExtensionContext) {
  diagnostics = vscode.languages.createDiagnosticCollection("emailens");
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = "emailens.showReport";
  output = vscode.window.createOutputChannel("Emailens");
  // A compiled template previews as its output, not as its source.
  preview.useSource((document) =>
    formatOf(document.uri.fsPath) === "html"
      ? document.getText()
      : compiled.get(document.uri.toString()),
  );

  context.subscriptions.push(
    diagnostics,
    status,
    output,
    vscode.commands.registerCommand("emailens.lintDocument", () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) void lint(editor.document);
    }),
    vscode.commands.registerCommand("emailens.showReport", showReport),
    vscode.commands.registerCommand("emailens.preview", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !shouldLint(editor.document)) {
        void vscode.window.showInformationMessage("Emailens: open an email to preview it.");
        return;
      }
      // A framework template is compiled on the lint path. Run it first so the
      // preview has an email to show rather than an empty panel.
      if (formatOf(editor.document.uri.fsPath) !== "html") {
        await lint(editor.document);
      }
      preview.open(editor.document, context);
    }),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (config().get<string>("run") !== "onSave") schedule(e.document);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => void lint(document)),
    vscode.workspace.onDidOpenTextDocument((document) => void lint(document)),
    vscode.workspace.onDidCloseTextDocument(forget),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      updateStatus();
      // The preview follows the front-most email rather than pinning to the one
      // it was opened from — switching files and seeing the old preview is a
      // quiet way to look at the wrong render.
      if (editor && shouldLint(editor.document)) preview.follow(editor.document);
    }),
    vscode.languages.registerCodeActionsProvider(
      EMAIL_DOCUMENTS,
      new EmailensFixes(),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, FIX_ALL] },
    ),
    vscode.commands.registerCommand("emailens.fixAll", async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const edit = fixAllEdit(editor.document);
      if (!edit) {
        void vscode.window.showInformationMessage(
          "Emailens: nothing here can be repaired automatically.",
        );
        return;
      }
      await vscode.workspace.applyEdit(edit);
    }),
    vscode.commands.registerCommand("emailens.copySnippet", async (snippet: string) => {
      await vscode.env.clipboard.writeText(snippet);
      void vscode.window.showInformationMessage("Emailens: fix snippet copied.");
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("emailens")) return;
      warned.clear();
      relintOpenDocuments();
      if (preview.isOpen()) preview.render(true);
    }),
    // Granting trust is the user saying "yes, run the compiler". Waiting for
    // them to also touch the file would read as the extension being broken.
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      hashes.clear();
      relintOpenDocuments();
    }),
  );

  // An email's CSS is part of the email: editing the stylesheet has to re-lint
  // the documents that link to it, not just the file itself.
  const styles = vscode.workspace.createFileSystemWatcher("**/*.css");
  const relintLinkers = () => {
    hashes.clear();
    for (const document of vscode.workspace.textDocuments) void lint(document);
  };
  context.subscriptions.push(
    styles,
    styles.onDidChange(relintLinkers),
    styles.onDidCreate(relintLinkers),
    styles.onDidDelete(relintLinkers),
  );

  const watcher = vscode.workspace.createFileSystemWatcher("**/{.emailensrc,package.json}");
  const reload = async () => {
    await loadProjectConfigs();
    relintOpenDocuments();
  };
  context.subscriptions.push(
    watcher,
    watcher.onDidChange(reload),
    watcher.onDidCreate(reload),
    watcher.onDidDelete(reload),
    vscode.workspace.onDidChangeWorkspaceFolders(reload),
    vscode.languages.registerHoverProvider(EMAIL_DOCUMENTS, new SupportHover()),
  );

  void reload();
}

export function deactivate() {
  for (const timer of timers.values()) clearTimeout(timer);
  preview.dispose();
}

function config() {
  return vscode.workspace.getConfiguration("emailens");
}

/** Project config per workspace folder, reloaded when the file changes. */
const projectConfigs = new Map<string, ProjectConfig | undefined>();

/**
 * Settings for a document, with the project file having the last word on the
 * fields it sets — see `workspace-config.ts` for why.
 */
function settingsFor(document: vscode.TextDocument): EditorConfig {
  const parsed = parseRules(config().get<unknown>("rules"));
  if (parsed.invalid.length) {
    // Loudly, once per lint: a rule someone believes is switched off but is
    // not is worse than no setting at all. They stop reading the panel for a
    // reason that was never true.
    warnOnce(
      `emailens.rules: ignoring ${parsed.invalid.join(", ")} — a severity must be "error", "warning", "info" or "off".`,
    );
  }

  const settings: EditorConfig = {
    clients: config().get<string[]>("clients", []),
    skip: config().get<string[]>("skip", []),
    include: config().get<string[]>("include", []),
    rules: parsed.rules,
  };
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  return mergeConfig(settings, folder ? projectConfigs.get(folder.uri.toString()) : undefined);
}

/** Say something in the output channel, but only the first time. */
const warned = new Set<string>();
function warnOnce(message: string) {
  if (warned.has(message)) return;
  warned.add(message);
  output.appendLine(`[${new Date().toISOString()}] ${message}`);
}

async function loadProjectConfigs() {
  projectConfigs.clear();
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    projectConfigs.set(folder.uri.toString(), await readProjectConfig(folder));
  }
}

async function readProjectConfig(
  folder: vscode.WorkspaceFolder,
): Promise<ProjectConfig | undefined> {
  const candidates: Array<[string, "emailensrc" | "package.json"]> = [
    [".emailensrc", "emailensrc"],
    ["package.json", "package.json"],
  ];

  for (const [name, kind] of candidates) {
    const uri = vscode.Uri.joinPath(folder.uri, name);
    let text: string;
    try {
      text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      continue;
    }
    const parsed = parseProjectConfig(text, kind);
    if (parsed) {
      output.appendLine(
        `${name}: using project config for ${overriddenFields(parsed).join(", ")}`,
      );
      return parsed;
    }
    // A .emailensrc that exists but doesn't parse is worth saying out loud —
    // silently linting with different settings is how a team drifts from CI.
    if (kind === "emailensrc") {
      output.appendLine(`${name}: could not be read as JSON — using editor settings instead`);
    }
  }
  return undefined;
}

/** Is this a document we lint? HTML, matching one of the configured globs. */
function shouldLint(document: vscode.TextDocument): boolean {
  if (!config().get<boolean>("enable", true)) return false;
  // VS Code has no built-in MJML language, so an `.mjml` file arrives as xml or
  // plaintext depending on what else the user has installed. The extension is
  // the reliable signal.
  if (document.languageId !== "html" && !document.uri.path.toLowerCase().endsWith(".mjml")) {
    return false;
  }
  if (document.uri.scheme !== "file" && document.uri.scheme !== "untitled") return false;

  const patterns = settingsFor(document).include;
  if (patterns.length === 0) return true;

  // VS Code's own glob engine, rather than a hand-rolled matcher or a
  // dependency: a DocumentFilter pattern is matched the same way `files.exclude`
  // and every other setting in the editor is.
  return patterns.some(
    (pattern) => vscode.languages.match({ pattern, scheme: document.uri.scheme }, document) > 0,
  );
}

function schedule(document: vscode.TextDocument) {
  const key = document.uri.toString();
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      void lint(document);
    }, DEBOUNCE_MS),
  );
}

async function lint(document: vscode.TextDocument) {
  if (!shouldLint(document)) return;

  const key = document.uri.toString();
  const text = document.getText();

  // An edit that leaves the text identical (a save, a whitespace undo) costs
  // nothing; the audit is the expensive part of the typing path.
  const hash = `${text.length}:${cheapHash(text)}`;
  if (hashes.get(key) === hash) return;
  hashes.set(key, hash);

  const generation = (generations.get(key) ?? 0) + 1;
  generations.set(key, generation);
  const superseded = () => generations.get(key) !== generation;

  if (text.length > MAX_HTML_SIZE) {
    tooLarge(document, `over ${Math.round(MAX_HTML_SIZE / 1024)} KB`);
    return;
  }

  // MJML and Maizzle sources are compiled before the engine sees them, using
  // the workspace's own compiler. Everything downstream then works on HTML the
  // author did not write, which is why positions are handled differently.
  const format = formatOf(document.uri.fsPath);
  let merged: { html: string; segments: Segment[] };

  if (format === "html") {
    // An email is often assembled from several files: the CSS behind a <link>
    // that a build step inlines, the markup split into partials. Both change
    // what it means to lint this one file.
    merged = config().get<boolean>("resolveStylesheetLinks", true)
      ? await withStylesheets(document, text)
      : { html: text, segments: [{ start: 0, end: text.length, sourceStart: 0 }] as Segment[] };
    if (superseded()) return;
  } else {
    const html = await compileForAnalysis(document, text, format);
    if (superseded()) return;
    if (!html) {
      compiled.delete(key);
      if (preview.previewing() === document) preview.render(true);
      return;
    }
    // A template is small and its output is not: a few lines of MJML become
    // kilobytes of tables. The source passed the size check; the HTML the
    // engine is about to be handed may not, and `auditEmail` throwing into the
    // output channel would leave the editor looking like it found nothing.
    if (html.length > MAX_HTML_SIZE) {
      compiled.delete(key);
      tooLarge(
        document,
        `${Math.round(html.length / 1024)} KB once compiled, over the ${Math.round(MAX_HTML_SIZE / 1024)} KB limit`,
      );
      return;
    }
    compiled.set(key, html);
    merged = { html, segments: [] };
  }

  // A compiled template is judged on its output, which is a whole document
  // even when the source is a partial.
  const fragment = isFragment(merged.html);
  const skip = [...(settingsFor(document).skip ?? [])];
  if (fragment) skip.push(...FRAGMENT_SKIP);

  let report: AuditReport;
  try {
    report = auditEmail(merged.html, {
      positions: true,
      skip: skip as AuditOptions["skip"],
    });
  } catch (err) {
    output.appendLine(`[${new Date().toISOString()}] ${document.uri.fsPath}: ${String(err)}`);
    return;
  }

  reports.set(key, report);
  await publish(document, report, merged.segments, fragment, format);
  if (superseded()) return;
  updateStatus();
  if (preview.previewing() === document) preview.render();
}

/**
 * Drop everything we know about a document.
 *
 * Fires on `onDidCloseTextDocument`, which VS Code raises when the document is
 * disposed — not when its last editor closes. A file can sit in the Problems
 * panel for a while after you close its tab, and that is the editor's
 * lifecycle rather than a leak here.
 */
/** Say why a document is not being linted, rather than leaving it blank. */
function tooLarge(document: vscode.TextDocument, why: string) {
  const message = `Emailens skips this document: it is ${why}.`;
  const diagnostic = new vscode.Diagnostic(
    document.lineAt(0).range,
    message,
    vscode.DiagnosticSeverity.Information,
  );
  diagnostic.source = "emailens";
  diagnostics.set(document.uri, [diagnostic]);
  published.set(document.uri.toString(), [document.uri.toString()]);
  status.text = "$(mail) too large";
  status.tooltip = message;
  status.show();
}

function forget(document: vscode.TextDocument) {
  const key = document.uri.toString();
  for (const other of published.get(key) ?? []) {
    if (other !== key) diagnostics.delete(vscode.Uri.parse(other));
  }
  published.delete(key);
  clearTimeout(timers.get(key));
  timers.delete(key);
  hashes.delete(key);
  reports.delete(key);
  compiled.delete(key);
  suppressed.delete(key);
  compileNotes.delete(key);
  generations.delete(key);
  diagnostics.delete(document.uri);
}

function relintOpenDocuments() {
  hashes.clear();
  for (const document of vscode.workspace.textDocuments) void lint(document);
}

/**
 * Read the local stylesheets this document links to, and fold them in.
 *
 * Analysing the email with its CSS is the only way to see the CSS at all: a
 * `<link>` is opaque, so a rule that breaks Outlook goes unreported until the
 * build inlines it, by which point nobody is looking.
 */
async function withStylesheets(document: vscode.TextDocument, text: string) {
  const links = findStylesheetLinks(text);
  if (links.length === 0) {
    return { html: text, segments: [{ start: 0, end: text.length, sourceStart: 0 }] as Segment[] };
  }

  const contents = new Map<string, string>();
  for (const link of links) {
    const uri = vscode.Uri.joinPath(document.uri, "..", link.href);
    try {
      contents.set(link.href, new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));
    } catch {
      // Missing or unreadable: leave the link alone rather than guess.
    }
  }
  return inlineStylesheets(text, contents);
}

/**
 * Publish diagnostics, each on the file that actually contains the problem.
 *
 * A rule written in `styles.css` is reported in `styles.css`, on its own line —
 * pointing at the `<link>` instead would be technically true and useless.
 */
async function publish(
  document: vscode.TextDocument,
  report: AuditReport,
  segments: Segment[],
  fragment: boolean,
  format: Format = "html",
) {
  const findings = toFindings(report, {
    clients: settingsFor(document).clients,
    maxOccurrencesPerRule: config().get<number>("maxOccurrencesPerRule", 20),
    rules: settingsFor(document).rules,
  });

  if (format !== "html") {
    publishCompiled(document, findings, fragment, format);
    return;
  }

  const byFile = new Map<string, vscode.Diagnostic[]>();
  const uris = new Map<string, vscode.Uri>();
  const own = document.uri.toString();
  byFile.set(own, []);
  uris.set(own, document.uri);

  // Directives are read per file, not per email: a finding reported in a
  // linked stylesheet is turned off by a comment in that stylesheet, which is
  // where whoever wrote the CSS would look for it.
  const rules = new Map<string, Suppressions>();
  const suppressionsFor = (target: vscode.TextDocument) => {
    const key = target.uri.toString();
    let found = rules.get(key);
    if (!found) rules.set(key, (found = suppressionsIn(target.getText())));
    return found;
  };
  let silenced = 0;

  for (const finding of findings) {
    // A partial cannot answer for the whole email, so the checks that describe
    // one are dropped rather than reported against a file that isn't it.
    if (fragment && isDocumentLevelRule(finding.code)) continue;

    let target = document;
    let range: vscode.Range;

    if (!finding.loc) {
      range = new vscode.Range(0, 0, 0, 0);
    } else {
      const origin = originOf(segments, finding.loc.offset);
      // No origin means the finding landed on markup we synthesised while
      // inlining; there is no honest place to show it.
      if (!origin) continue;

      if (origin.href) {
        const uri = vscode.Uri.joinPath(document.uri, "..", origin.href);
        try {
          target = await vscode.workspace.openTextDocument(uri);
        } catch {
          continue;
        }
      }
      const start = target.positionAt(origin.offset);
      const end = target.positionAt(origin.offset + finding.loc.length);
      range = new vscode.Range(start, end);
    }

    // A positionless finding passes no line, so only `disable-file` reaches
    // it. Reporting it at 0,0 is a fallback, not a claim about line 1.
    if (suppressionsFor(target).suppresses(finding.code, finding.loc ? range.start.line + 1 : undefined)) {
      silenced++;
      continue;
    }

    const diagnostic = new vscode.Diagnostic(range, finding.message, severityOf(finding.severity));
    diagnostic.source = `emailens(${finding.source})`;
    diagnostic.code = finding.code;
    describe(diagnostic, finding.code);

    // A finding in a linked stylesheet says nothing about which email pulled
    // it in. Open `styles.css` on its own and the Problems panel is a list of
    // email problems with no email in sight — this is what
    // `relatedInformation` is actually for.
    if (target !== document) {
      diagnostic.relatedInformation = [
        new vscode.DiagnosticRelatedInformation(
          new vscode.Location(document.uri, new vscode.Position(0, 0)),
          `linked from ${vscode.workspace.asRelativePath(document.uri)}`,
        ),
      ];
    }

    const key = target.uri.toString();
    if (!byFile.has(key)) {
      byFile.set(key, []);
      uris.set(key, target.uri);
    }
    byFile.get(key)!.push(diagnostic);
  }

  for (const [key, list] of byFile) diagnostics.set(uris.get(key)!, list);
  noteSuppressions(document, silenced, rules.get(own));
  // Remember which files this document put diagnostics on, so they can be
  // cleared when it stops producing them.
  const previous = published.get(own) ?? [];
  for (const key of previous) {
    if (!byFile.has(key) && key !== own) diagnostics.delete(vscode.Uri.parse(key));
  }
  published.set(own, [...byFile.keys()]);
}

/**
 * Compile a framework source with the workspace's own compiler, reporting the
 * failure in the Problems panel rather than swallowing it.
 *
 * Returns the HTML, or undefined when there is nothing to analyse — in which
 * case the reason is already on screen. A template that will not compile is
 * the most important thing the extension can tell you about it, so it replaces
 * the diagnostics rather than leaving a stale set behind.
 */
async function compileForAnalysis(
  document: vscode.TextDocument,
  text: string,
  format: Exclude<Format, "html">,
): Promise<string | undefined> {
  // Compiling means running the workspace's own `mjml`, which is code from the
  // folder that was just opened. That is precisely what Restricted Mode exists
  // to prevent, so the compiler does not run until the folder is trusted. HTML
  // linting is unaffected: it never executes anything.
  if (!vscode.workspace.isTrusted) {
    setSingleDiagnostic(
      document,
      `${format.toUpperCase()} templates are compiled with this workspace's own compiler, which runs code from the folder. Trust the workspace to lint this file. HTML emails are linted either way.`,
      vscode.DiagnosticSeverity.Information,
    );
    return undefined;
  }

  const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath;
  if (!root) {
    setSingleDiagnostic(
      document,
      `Open the folder containing this ${format} template so its compiler can be found.`,
      vscode.DiagnosticSeverity.Information,
    );
    return undefined;
  }

  const result = await compileInWorkspace(text, format, root);
  if (result.ok) {
    // MJML's own complaints about the template — "font-size only accepts px" —
    // are the most template-specific advice available and are lost otherwise.
    compileNotes.set(
      document.uri.toString(),
      (result.notes ?? []).map((note) => {
        const at = note.line && note.line >= 1 && note.line <= document.lineCount ? note.line - 1 : 0;
        const diagnostic = new vscode.Diagnostic(
          document.lineAt(at).range,
          note.message,
          vscode.DiagnosticSeverity.Warning,
        );
        diagnostic.source = `emailens(${format})`;
        return diagnostic;
      }),
    );
    return result.html;
  }
  compileNotes.delete(document.uri.toString());

  const message =
    result.reason === "missing"
      ? `${result.message} Install it with \`${result.install}\`.`
      : result.message;
  setSingleDiagnostic(
    document,
    message,
    result.reason === "missing"
      ? vscode.DiagnosticSeverity.Information
      : vscode.DiagnosticSeverity.Error,
    result.line,
  );
  output.appendLine(`[${new Date().toISOString()}] ${document.uri.fsPath}: ${result.message}`);
  return undefined;
}

/** Replace a document's diagnostics with one entry, on `line` if we have one. */
function setSingleDiagnostic(
  document: vscode.TextDocument,
  message: string,
  severity: vscode.DiagnosticSeverity,
  line?: number,
) {
  const at = line && line >= 1 && line <= document.lineCount ? line - 1 : 0;
  const diagnostic = new vscode.Diagnostic(document.lineAt(at).range, message, severity);
  diagnostic.source = "emailens";
  diagnostics.set(document.uri, [diagnostic]);
  published.set(document.uri.toString(), [document.uri.toString()]);
}

/**
 * Publish findings for a source that was compiled before analysis.
 *
 * The positions in the report describe generated HTML the author never wrote,
 * so they are thrown away rather than translated by guesswork. A finding is
 * placed where its property occurs exactly once in the source, and reported
 * against the file otherwise — with the reason said out loud, so nobody
 * mistakes "no position" for "no problem".
 */
function publishCompiled(
  document: vscode.TextDocument,
  findings: Finding[],
  fragment: boolean,
  format: Exclude<Format, "html">,
) {
  const source = document.getText();
  const suppressions = suppressionsIn(source);
  let silenced = 0;
  const list: vscode.Diagnostic[] = [...(compileNotes.get(document.uri.toString()) ?? [])];
  // Occurrences of one rule collapse: they were distinct positions in the
  // generated HTML, and here they would be the same position repeated.
  const seen = new Set<string>();

  for (const finding of findings) {
    if (fragment && isDocumentLevelRule(finding.code)) continue;
    const key = `${finding.code}:${finding.message}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const at = locateInSource(source, finding.code);
    const range = at
      ? new vscode.Range(document.positionAt(at.offset), document.positionAt(at.offset + at.length))
      : new vscode.Range(0, 0, 0, 0);

    // Most findings in a compiled template have no position in the source, so
    // most of them can only be turned off with `emailens-disable-file`. That
    // is a real limitation of compiling without source maps (engine#7), not a
    // reason to pretend they are all on line 1.
    if (suppressions.suppresses(finding.code, at ? range.start.line + 1 : undefined)) {
      silenced++;
      continue;
    }

    const diagnostic = new vscode.Diagnostic(
      range,
      at
        ? finding.message
        : `${finding.message} (in the compiled output — ${format.toUpperCase()} sources have no source map yet)`,
      severityOf(finding.severity),
    );
    diagnostic.source = `emailens(${finding.source})`;
    diagnostic.code = finding.code;
    describe(diagnostic, finding.code);
    list.push(diagnostic);
  }

  diagnostics.set(document.uri, list);
  noteSuppressions(document, silenced, suppressions);
  // A compiled source never puts findings in another file: there is no <link>
  // to follow, and its partials are the compiler's business.
  const own = document.uri.toString();
  for (const key of published.get(own) ?? []) {
    if (key !== own) diagnostics.delete(vscode.Uri.parse(key));
  }
  published.set(own, [own]);
}

/**
 * Remember what a document silenced, for `Emailens: Show Full Report`.
 *
 * A suppression that nothing ever mentions is how a stale disable comment
 * outlives the problem it was written for — and how someone comes to believe a
 * file is clean when it is only quiet.
 */
function noteSuppressions(
  document: vscode.TextDocument,
  silenced: number,
  suppressions: Suppressions | undefined,
) {
  const key = document.uri.toString();
  if (!silenced && !suppressions?.count) {
    suppressed.delete(key);
    return;
  }
  suppressed.set(key, { silenced, stale: suppressions?.unused() ?? [] });
}

/**
 * Turn the rule code into a link, where caniemail has a page for it.
 *
 * VS Code renders the object form of `code` as a link in the Problems panel
 * and the hover, which is where every other linter sends people to read about
 * a rule. Ours was a dead string: someone wanting to know *why* Outlook drops
 * `border-radius` had nowhere to click.
 *
 * Only where a real page exists. The engine ships the URLs rather than
 * deriving them — `<abbr>` is `html-abbr`, `:hover` is
 * `css-pseudo-class-hover` — because a link to a 404 is worse than none, and
 * the rule ids that are ours rather than caniemail's (`img-missing-alt`) have
 * no page and stay plain strings.
 */
function describe(diagnostic: vscode.Diagnostic, code: string) {
  const href = featureUrl(code);
  if (href) diagnostic.code = { value: code, target: vscode.Uri.parse(href) };
}

/**
 * The rule a diagnostic is for, whichever shape its `code` is in.
 *
 * Linked findings carry `{ value, target }`; the rest carry a bare string.
 * Everything that dispatches on the rule has to go through here, or a linked
 * finding silently stops matching and its Quick Fix disappears.
 */
function ruleOf(diagnostic: vscode.Diagnostic): string {
  const code = diagnostic.code;
  if (code && typeof code === "object" && "value" in code) return String(code.value);
  return String(code ?? "");
}

function severityOf(severity: Finding["severity"]): vscode.DiagnosticSeverity {
  switch (severity) {
    case "error":
      return vscode.DiagnosticSeverity.Error;
    case "warning":
      return vscode.DiagnosticSeverity.Warning;
    default:
      return vscode.DiagnosticSeverity.Information;
  }
}

function updateStatus() {
  const editor = vscode.window.activeTextEditor;
  const report = editor && reports.get(editor.document.uri.toString());
  if (!report) {
    status.hide();
    return;
  }

  const worst = worstClient(report.compatibility.scores);
  if (!worst) {
    status.hide();
    return;
  }

  const name = EMAIL_CLIENTS.find((c) => c.id === worst.clientId)?.name ?? worst.clientId;
  status.text = `$(mail) ${worst.score} ${name}`;
  status.tooltip = new vscode.MarkdownString(
    `**Emailens** — worst-scoring client\n\n${name}: ${worst.score}/100\n\nClick for the full report.`,
  );
  status.show();
}

function showReport() {
  const editor = vscode.window.activeTextEditor;
  const report = editor && reports.get(editor.document.uri.toString());
  if (!report) {
    void vscode.window.showInformationMessage("Emailens: no report for the active editor yet.");
    return;
  }

  output.clear();
  output.appendLine(editor.document.uri.fsPath);
  output.appendLine("");
  for (const client of EMAIL_CLIENTS) {
    const score = report.compatibility.scores[client.id];
    if (!score) continue;
    output.appendLine(
      `${String(score.score).padStart(3)}  ${client.name.padEnd(24)} ` +
        `${score.errors} err, ${score.warnings} warn, ${score.info} info`,
    );
  }
  const silence = suppressed.get(editor.document.uri.toString());
  if (silence) {
    output.appendLine("");
    output.appendLine(
      `${silence.silenced} finding${silence.silenced === 1 ? "" : "s"} suppressed by comments in this file.`,
    );
    // A directive that silences nothing is a stale disable comment outliving
    // the problem it was written for. Nothing else in the editor would ever
    // mention it, so the report has to.
    for (const stale of silence.stale) {
      const rules = stale.rules?.join(", ") ?? "everything";
      output.appendLine(
        `  line ${stale.line}: emailens-${stale.kind} ${rules} — silenced nothing, safe to delete`,
      );
    }
  }

  output.appendLine("");
  output.appendLine(JSON.stringify(report, null, 2));
  output.show(true);
}

/**
 * Every mechanical repair available in `document` right now, as one edit.
 *
 * Read from the published diagnostics rather than from `context.diagnostics`:
 * a source action is requested for the whole document, and what VS Code hands
 * back in the context is not guaranteed to be all of them.
 *
 * A `WorkspaceEdit` applies its edits against the original text in one
 * transaction, so nothing needs rebasing — but it rejects the whole edit if
 * two of them overlap. Two clients can report the same characters, and a
 * repair for one is often a repair for both, so the overlapping ones are
 * dropped rather than allowed to poison the batch. Whatever is left over is
 * still there next time, which is why running this twice is meaningful.
 */
function fixAllEdit(document: vscode.TextDocument): vscode.WorkspaceEdit | undefined {
  const text = document.getText();
  const repairs: Edit[] = [];

  for (const diagnostic of diagnostics.get(document.uri) ?? []) {
    if (!String(diagnostic.source ?? "").startsWith("emailens")) continue;
    const repair = repairFor(text, ruleOf(diagnostic), locOf(document, diagnostic));
    // Only what `repairFor` will do mechanically. The copy-a-snippet actions
    // need judgement, and fix-all must not quietly become fix-all-plus-guesses
    // in a file someone is about to send.
    if (repair) repairs.push(repair);
  }

  repairs.sort((a, b) => b.offset - a.offset);

  const edit = new vscode.WorkspaceEdit();
  let taken = Infinity;
  let count = 0;
  for (const repair of repairs) {
    // `max(length, 1)` so two insertions at the same point cannot both land:
    // they have no width to overlap with, and VS Code would apply them in an
    // order nobody chose.
    if (repair.offset + Math.max(repair.length, 1) > taken) continue;
    taken = repair.offset;
    count++;
    edit.replace(
      document.uri,
      new vscode.Range(
        document.positionAt(repair.offset),
        document.positionAt(repair.offset + repair.length),
      ),
      repair.newText,
    );
  }

  return count ? edit : undefined;
}

/** A diagnostic's range, as the engine's own location shape. */
function locOf(document: vscode.TextDocument, diagnostic: vscode.Diagnostic) {
  const offset = document.offsetAt(diagnostic.range.start);
  return {
    line: diagnostic.range.start.line + 1,
    column: diagnostic.range.start.character + 1,
    endLine: diagnostic.range.end.line + 1,
    endColumn: diagnostic.range.end.character + 1,
    offset,
    length: document.offsetAt(diagnostic.range.end) - offset,
  };
}

/**
 * "Ignore this here" as an edit: a directive comment on the line above, at the
 * same indentation, in the spelling that line's context actually parses.
 */
function silenceAction(
  document: vscode.TextDocument,
  diagnostic: vscode.Diagnostic,
  rule: string,
): vscode.CodeAction {
  const syntax = commentSyntaxAt(
    document.getText(),
    document.offsetAt(diagnostic.range.start),
    document.languageId,
  );
  // An empty range is the fallback for a finding with no position — a
  // document-level rule, or one in a compiled template. A line-scoped comment
  // cannot reach those, so offering one would be an action that appears to
  // work and does not.
  const positionless = diagnostic.range.isEmpty;

  const action = new vscode.CodeAction(
    positionless ? `Ignore ${rule} in this file` : `Ignore ${rule} on this line`,
    vscode.CodeActionKind.QuickFix,
  );

  const line = document.lineAt(positionless ? 0 : diagnostic.range.start.line);
  const indent = positionless ? "" : line.text.slice(0, line.firstNonWhitespaceCharacterIndex);
  const comment = positionless
    ? fileComment(rule, syntax)
    : disableComment(rule, syntax);

  action.edit = new vscode.WorkspaceEdit();
  action.edit.insert(document.uri, new vscode.Position(line.lineNumber, 0), `${indent}${comment}\n`);
  action.diagnostics = [diagnostic];
  // Below the repair, which is almost always the better answer.
  action.isPreferred = false;
  return action;
}

/** FNV-1a. Not cryptographic — this only has to notice that text changed. */
function cheapHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Quick Fixes for the findings that have a mechanical repair.
 *
 * A diagnostic carries the rule as its code and the exact characters as its
 * range, so a repair is computed against the document text and offered as a
 * real edit. Findings that need judgement get their snippet offered for
 * copying instead of being applied silently.
 */
class EmailensFixes implements vscode.CodeActionProvider {
  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    const text = document.getText();
    // The engine keeps a separate snippet per framework — MJML's `word-break`
    // fix is an `<mj-text>` attribute, not a `<td>` — and offering the HTML one
    // in a template is advice the author cannot use.
    const framework = formatOf(document.uri.fsPath) === "mjml" ? ("mjml" as const) : undefined;

    for (const diagnostic of context.diagnostics) {
      if (!String(diagnostic.source ?? "").startsWith("emailens")) continue;
      if (!diagnostic.range.intersection(range)) continue;

      const rule = ruleOf(diagnostic);
      const repair = repairFor(text, rule, locOf(document, diagnostic));
      if (repair) actions.push(editAction(document, diagnostic, repair));

      // How anyone discovers the syntax at all. Offered on every finding,
      // including the ones with no mechanical repair — those are the findings
      // most likely to be a deliberate choice.
      if (rule) actions.push(silenceAction(document, diagnostic, rule));

      // The client this was reported for, recovered from the source label the
      // diagnostic carries: `emailens(gmail-web)`.
      const client = /emailens\(([^)\s]+)/.exec(String(diagnostic.source))?.[1];
      const snippet = client ? snippetFor(rule, client, framework) : undefined;
      if (snippet) {
        const action = new vscode.CodeAction(
          `Copy fix: ${snippet.description}`,
          vscode.CodeActionKind.QuickFix,
        );
        action.command = {
          command: "emailens.copySnippet",
          title: "Copy fix snippet",
          arguments: [snippet.snippet],
        };
        action.diagnostics = [diagnostic];
        actions.push(action);
      }
    }

    // Source actions are requested for the whole document, with `only` set —
    // that is how `editor.codeActionsOnSave` reaches us. Offered on the
    // lightbulb too, where `only` is absent, because that is where anyone
    // would look for it.
    if (!context.only || context.only.contains(FIX_ALL)) {
      const edit = fixAllEdit(document);
      if (edit) {
        const all = new vscode.CodeAction("Fix all Emailens problems", FIX_ALL);
        all.edit = edit;
        actions.push(all);
      }
    }

    return actions;
  }
}

function editAction(
  document: vscode.TextDocument,
  diagnostic: vscode.Diagnostic,
  repair: Edit,
): vscode.CodeAction {
  const action = new vscode.CodeAction(repair.title, vscode.CodeActionKind.QuickFix);
  action.diagnostics = [diagnostic];
  action.isPreferred = true;
  action.edit = new vscode.WorkspaceEdit();
  const start = document.positionAt(repair.offset);
  const end = document.positionAt(repair.offset + repair.length);
  action.edit.replace(document.uri, new vscode.Range(start, end), repair.newText);
  return action;
}

/**
 * What happens to the property under the cursor, in every client.
 *
 * The diagnostic says a property is broken; this answers the question that
 * follows — broken where — without a trip to caniemail.
 */
class SupportHover implements vscode.HoverProvider {
  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    if (!shouldLint(document)) return undefined;
    const declaration = declarationAt(document.getText(), document.offsetAt(position));
    if (!declaration) return undefined;
    const markdown = supportMarkdown(declaration.property, declaration.value);
    if (!markdown) return undefined;
    return new vscode.Hover(new vscode.MarkdownString(markdown));
  }
}
