import * as vscode from "vscode";
import { auditEmail, EMAIL_CLIENTS, MAX_HTML_SIZE } from "@emailens/engine";
import type { AuditOptions, AuditReport } from "@emailens/engine";
import { toFindings, worstClient, type Finding } from "./report";
import * as preview from "./preview/panel";
import { repairFor, snippetFor, type Edit } from "./fixes";
import { declarationAt, supportMarkdown } from "./hover";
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
/** Content hash per document, so an edit that changes nothing costs nothing. */
const hashes = new Map<string, string>();
const timers = new Map<string, NodeJS.Timeout>();
/** Which files each document has published diagnostics onto (its stylesheets). */
const published = new Map<string, string[]>();

export function activate(context: vscode.ExtensionContext) {
  diagnostics = vscode.languages.createDiagnosticCollection("emailens");
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  status.command = "emailens.showReport";
  output = vscode.window.createOutputChannel("Emailens");

  context.subscriptions.push(
    diagnostics,
    status,
    output,
    vscode.commands.registerCommand("emailens.lintDocument", () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) void lint(editor.document);
    }),
    vscode.commands.registerCommand("emailens.showReport", showReport),
    vscode.commands.registerCommand("emailens.preview", () => {
      const editor = vscode.window.activeTextEditor;
      if (editor && shouldLint(editor.document)) preview.open(editor.document, context);
      else void vscode.window.showInformationMessage("Emailens: open an email to preview it.");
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
      { language: "html" },
      new EmailensFixes(),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
    ),
    vscode.commands.registerCommand("emailens.copySnippet", async (snippet: string) => {
      await vscode.env.clipboard.writeText(snippet);
      void vscode.window.showInformationMessage("Emailens: fix snippet copied.");
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("emailens")) return;
      relintOpenDocuments();
      if (preview.isOpen()) preview.render(true);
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
    vscode.languages.registerHoverProvider({ language: "html" }, new SupportHover()),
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
  const settings: EditorConfig = {
    clients: config().get<string[]>("clients", []),
    skip: config().get<string[]>("skip", []),
    include: config().get<string[]>("include", []),
  };
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  return mergeConfig(settings, folder ? projectConfigs.get(folder.uri.toString()) : undefined);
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
  if (document.languageId !== "html") return false;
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

  if (text.length > MAX_HTML_SIZE) {
    diagnostics.set(document.uri, []);
    status.text = "$(mail) too large";
    status.tooltip = `Emailens skips documents over ${Math.round(MAX_HTML_SIZE / 1024)} KB.`;
    status.show();
    return;
  }

  // An email is often assembled from several files: the CSS behind a <link>
  // that a build step inlines, the markup split into partials. Both change what
  // it means to lint this one file.
  const merged = config().get<boolean>("resolveStylesheetLinks", true)
    ? await withStylesheets(document, text)
    : { html: text, segments: [{ start: 0, end: text.length, sourceStart: 0 }] as Segment[] };
  const fragment = isFragment(text);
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
  await publish(document, report, merged.segments, fragment);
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
) {
  const findings = toFindings(report, {
    clients: settingsFor(document).clients,
    maxOccurrencesPerRule: config().get<number>("maxOccurrencesPerRule", 20),
  });

  const byFile = new Map<string, vscode.Diagnostic[]>();
  const uris = new Map<string, vscode.Uri>();
  const own = document.uri.toString();
  byFile.set(own, []);
  uris.set(own, document.uri);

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

    const diagnostic = new vscode.Diagnostic(range, finding.message, severityOf(finding.severity));
    diagnostic.source = `emailens(${finding.source})`;
    diagnostic.code = finding.code;

    const key = target.uri.toString();
    if (!byFile.has(key)) {
      byFile.set(key, []);
      uris.set(key, target.uri);
    }
    byFile.get(key)!.push(diagnostic);
  }

  for (const [key, list] of byFile) diagnostics.set(uris.get(key)!, list);
  // Remember which files this document put diagnostics on, so they can be
  // cleared when it stops producing them.
  const previous = published.get(own) ?? [];
  for (const key of previous) {
    if (!byFile.has(key) && key !== own) diagnostics.delete(vscode.Uri.parse(key));
  }
  published.set(own, [...byFile.keys()]);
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
  output.appendLine("");
  output.appendLine(JSON.stringify(report, null, 2));
  output.show(true);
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

    for (const diagnostic of context.diagnostics) {
      if (!String(diagnostic.source ?? "").startsWith("emailens")) continue;
      if (!diagnostic.range.intersection(range)) continue;

      const rule = String(diagnostic.code ?? "");
      const loc = {
        line: diagnostic.range.start.line + 1,
        column: diagnostic.range.start.character + 1,
        endLine: diagnostic.range.end.line + 1,
        endColumn: diagnostic.range.end.character + 1,
        offset: document.offsetAt(diagnostic.range.start),
        length:
          document.offsetAt(diagnostic.range.end) - document.offsetAt(diagnostic.range.start),
      };

      const repair = repairFor(text, rule, loc);
      if (repair) actions.push(editAction(document, diagnostic, repair));

      // The client this was reported for, recovered from the source label the
      // diagnostic carries: `emailens(gmail-web)`.
      const client = /emailens\(([^)\s]+)/.exec(String(diagnostic.source))?.[1];
      const snippet = client ? snippetFor(rule, client) : undefined;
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
