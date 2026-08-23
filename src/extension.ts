import * as vscode from "vscode";
import { auditEmail, EMAIL_CLIENTS, MAX_HTML_SIZE } from "@emailens/engine";
import type { AuditOptions, AuditReport } from "@emailens/engine";
import { toFindings, worstClient, type Finding } from "./report";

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
      if (editor) lint(editor.document);
    }),
    vscode.commands.registerCommand("emailens.showReport", showReport),
    vscode.workspace.onDidChangeTextDocument((e) => {
      if (config().get<string>("run") !== "onSave") schedule(e.document);
    }),
    vscode.workspace.onDidSaveTextDocument(lint),
    vscode.workspace.onDidOpenTextDocument(lint),
    vscode.workspace.onDidCloseTextDocument(forget),
    vscode.window.onDidChangeActiveTextEditor(() => updateStatus()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("emailens")) relintOpenDocuments();
    }),
  );

  relintOpenDocuments();
}

export function deactivate() {
  for (const timer of timers.values()) clearTimeout(timer);
}

function config() {
  return vscode.workspace.getConfiguration("emailens");
}

/** Is this a document we lint? HTML, matching one of the configured globs. */
function shouldLint(document: vscode.TextDocument): boolean {
  if (!config().get<boolean>("enable", true)) return false;
  if (document.languageId !== "html") return false;
  if (document.uri.scheme !== "file" && document.uri.scheme !== "untitled") return false;

  const patterns = config().get<string[]>("include", []);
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
      lint(document);
    }, DEBOUNCE_MS),
  );
}

function lint(document: vscode.TextDocument) {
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

  let report: AuditReport;
  try {
    report = auditEmail(text, {
      positions: true,
      skip: config().get<AuditOptions["skip"]>("skip", []),
    });
  } catch (err) {
    output.appendLine(`[${new Date().toISOString()}] ${document.uri.fsPath}: ${String(err)}`);
    return;
  }

  reports.set(key, report);
  diagnostics.set(document.uri, toDiagnostics(document, report));
  updateStatus();
}

function forget(document: vscode.TextDocument) {
  const key = document.uri.toString();
  clearTimeout(timers.get(key));
  timers.delete(key);
  hashes.delete(key);
  reports.delete(key);
  diagnostics.delete(document.uri);
}

function relintOpenDocuments() {
  hashes.clear();
  for (const document of vscode.workspace.textDocuments) lint(document);
}

function toDiagnostics(document: vscode.TextDocument, report: AuditReport): vscode.Diagnostic[] {
  const findings = toFindings(report, {
    clients: config().get<string[]>("clients", []),
    maxOccurrencesPerRule: config().get<number>("maxOccurrencesPerRule", 20),
  });

  return findings.map((finding) => {
    const diagnostic = new vscode.Diagnostic(
      rangeOf(document, finding),
      finding.message,
      severityOf(finding.severity),
    );
    diagnostic.source = `emailens(${finding.source})`;
    diagnostic.code = finding.code;
    return diagnostic;
  });
}

/**
 * Where to underline. A finding with no position is about the document as a
 * whole, so it lands on the first line rather than being dropped — the Problems
 * panel is where a user looks for "is anything wrong with this email".
 */
function rangeOf(document: vscode.TextDocument, finding: Finding): vscode.Range {
  if (!finding.loc) return new vscode.Range(0, 0, 0, 0);
  const start = document.positionAt(finding.loc.offset);
  const end = document.positionAt(finding.loc.offset + finding.loc.length);
  return new vscode.Range(start, end);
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
