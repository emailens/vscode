import * as vscode from "vscode";
import { EMAIL_CLIENTS, createSession } from "@emailens/engine";
import { previewHtml, scoreChips, type ClientScore, type PreviewState } from "./content";

/**
 * The preview panel.
 *
 * One panel, following whichever email document is in front — a second panel
 * per file would multiply the transform work for a view you can only read one
 * of at a time.
 */
let panel: vscode.WebviewPanel | undefined;
let source: vscode.TextDocument | undefined;
let state: PreviewState = { clientId: "gmail-web", darkMode: false, loadRemoteImages: false };

function config() {
  return vscode.workspace.getConfiguration("emailens");
}

export function isOpen(): boolean {
  return panel !== undefined;
}

/** The document the preview is currently showing, if any. */
export function previewing(): vscode.TextDocument | undefined {
  return source;
}

export function open(document: vscode.TextDocument, context: vscode.ExtensionContext) {
  source = document;
  state = {
    clientId: config().get<string>("preview.defaultClient", "gmail-web"),
    darkMode: false,
    loadRemoteImages: config().get<boolean>("preview.loadRemoteImages", false),
  };

  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside, true);
    render(true);
    return;
  }

  panel = vscode.window.createWebviewPanel(
    "emailens.preview",
    "Email Preview",
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    // No local resources: everything the page needs is inline, so there is
    // nothing for it to load off disk.
    { enableScripts: true, localResourceRoots: [] },
  );

  panel.onDidDispose(
    () => {
      panel = undefined;
      source = undefined;
    },
    undefined,
    context.subscriptions,
  );

  panel.webview.onDidReceiveMessage(
    (message: { type: string; clientId?: string }) => {
      switch (message.type) {
        case "selectClient":
          if (message.clientId) state = { ...state, clientId: message.clientId };
          break;
        case "toggleDark":
          state = { ...state, darkMode: !state.darkMode };
          break;
        case "toggleImages":
          state = { ...state, loadRemoteImages: !state.loadRemoteImages };
          break;
        default:
          return;
      }
      // The chrome reflects state, so these rebuild the page; a keystroke
      // does not (see `render`).
      render(true);
    },
    undefined,
    context.subscriptions,
  );

  render(true);
}

/** Point the preview at another document, e.g. when the active editor changes. */
export function follow(document: vscode.TextDocument) {
  if (!panel || source === document) return;
  source = document;
  render(true);
}

/**
 * Re-render.
 *
 * `full` rebuilds the page, which is right when the chrome changed. A document
 * edit posts a message instead: replacing the document would reset the reader's
 * scroll position on every keystroke.
 */
export function render(full = false) {
  if (!panel || !source) return;

  const client = EMAIL_CLIENTS.find((c) => c.id === state.clientId);
  const wantsDark = state.darkMode && (client?.darkModeSupport ?? false);

  const session = createSession(source.getText());
  const transformed = session.transformForClient(state.clientId);
  const html = wantsDark ? session.simulateDarkMode(state.clientId).html : transformed.html;
  const scores = session.score(session.analyze()) as Record<string, ClientScore>;

  panel.title = `Preview — ${client?.name ?? state.clientId}`;

  if (full) {
    panel.webview.html = previewHtml(nonce(), {
      ...state,
      html,
      scores,
      warningCount: transformed.warnings.length,
      darkModeUnsupported: client ? !client.darkModeSupport : false,
    });
    return;
  }

  void panel.webview.postMessage({
    type: "render",
    html,
    warningCount: transformed.warnings.length,
    chips: scoreChips(scores, state.clientId),
  });
}

export function dispose() {
  panel?.dispose();
  panel = undefined;
  source = undefined;
}

function nonce(): string {
  let value = "";
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) value += alphabet[Math.floor(Math.random() * alphabet.length)];
  return value;
}
