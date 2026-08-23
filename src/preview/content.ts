/**
 * The preview webview's markup.
 *
 * Free of the `vscode` module so the security-critical parts — the sandbox, the
 * content security policy, the escaping — can be tested directly.
 *
 * The email itself is rendered inside a sandboxed iframe with no
 * `allow-scripts` and no `allow-same-origin`: previewed HTML is arbitrary
 * content, often written by someone else, sometimes carrying a tracking pixel.
 * A `srcdoc` iframe also inherits the embedding document's CSP, so that policy
 * is what actually decides whether the email can reach the network.
 */
import { EMAIL_CLIENTS } from "@emailens/engine";

export interface ClientScore {
  score: number;
  errors: number;
  warnings: number;
  info: number;
}

export interface PreviewState {
  clientId: string;
  darkMode: boolean;
  /** Off by default: loading an email's images fires its tracking pixels. */
  loadRemoteImages: boolean;
}

export interface PreviewData extends PreviewState {
  /** HTML already transformed for the selected client. */
  html: string;
  scores: Record<string, ClientScore>;
  /** Warnings the transform reported for this client. */
  warningCount: number;
  /** Set when the client can't show dark mode, so the toggle explains itself. */
  darkModeUnsupported?: boolean;
}

/** Content-Security-Policy for the webview, and so for the email inside it. */
export function contentSecurityPolicy(nonce: string, loadRemoteImages: boolean): string {
  // `img-src` is the whole privacy story: with remote images off, an email can
  // only show what it carries inline, so previewing it sends no request to the
  // sender's servers.
  const img = loadRemoteImages ? "https: http: data:" : "data:";
  return [
    "default-src 'none'",
    `img-src ${img}`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    `script-src 'nonce-${nonce}'`,
    "frame-src 'self'",
  ].join("; ");
}

export function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A client's score, coloured the way the CLI colours it. */
function scoreClass(score: number): string {
  if (score >= 90) return "good";
  if (score >= 70) return "fair";
  return "poor";
}

export function clientOptions(selected: string): string {
  const groups: Array<[string, typeof EMAIL_CLIENTS]> = [
    ["Webmail", EMAIL_CLIENTS.filter((c) => c.category === "webmail")],
    ["Desktop", EMAIL_CLIENTS.filter((c) => c.category === "desktop")],
    ["Mobile", EMAIL_CLIENTS.filter((c) => c.category === "mobile")],
  ];

  return groups
    .map(([label, clients]) => {
      const options = clients
        .map(
          (c) =>
            `<option value="${escapeAttribute(c.id)}"${c.id === selected ? " selected" : ""}>` +
            `${escapeText(c.name)}${c.deprecated ? " (deprecated)" : ""}</option>`,
        )
        .join("");
      return `<optgroup label="${escapeAttribute(label)}">${options}</optgroup>`;
    })
    .join("");
}

/** The score chips: every client, worst first, the selected one highlighted. */
export function scoreChips(scores: Record<string, ClientScore>, selected: string): string {
  const entries = Object.entries(scores).sort(([, a], [, b]) => a.score - b.score);
  return entries
    .map(([clientId, score]) => {
      const name = EMAIL_CLIENTS.find((c) => c.id === clientId)?.name ?? clientId;
      const classes = ["chip", scoreClass(score.score), clientId === selected ? "selected" : ""]
        .filter(Boolean)
        .join(" ");
      return (
        `<button class="${classes}" data-client="${escapeAttribute(clientId)}" ` +
        `title="${escapeAttribute(`${name}: ${score.errors} errors, ${score.warnings} warnings`)}">` +
        `${escapeText(name)}<span class="score">${score.score}</span></button>`
      );
    })
    .join("");
}

/**
 * The webview document.
 *
 * The email is not written in here — it arrives by message and is assigned to
 * the iframe's `srcdoc`, so a keystroke re-renders the email without rebuilding
 * the page or losing the reader's scroll position.
 */
export function previewHtml(nonce: string, data: PreviewData): string {
  const csp = contentSecurityPolicy(nonce, data.loadRemoteImages);
  const darkDisabled = data.darkModeUnsupported ? " disabled" : "";
  const darkTitle = data.darkModeUnsupported
    ? "This client has no dark mode"
    : "Simulate the client's dark mode";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">
<style>
  body { margin: 0; font-family: var(--vscode-font-family);
         /* The editor's own size — without this the webview falls back to the
            browser default and the chrome renders a third too large. */
         font-size: var(--vscode-font-size, 13px);
         color: var(--vscode-foreground);
         background: var(--vscode-editor-background); display: flex; flex-direction: column; height: 100vh; }
  .bar { display: flex; gap: .5rem; align-items: center; padding: .5rem; flex-wrap: wrap;
         border-bottom: 1px solid var(--vscode-panel-border); }
  select, button { font: inherit; color: var(--vscode-foreground);
                   background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-panel-border);
                   border-radius: 3px; padding: .2rem .5rem; cursor: pointer; }
  button[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  button:disabled { opacity: .5; cursor: default; }
  .chips { display: flex; gap: .25rem; overflow-x: auto; padding: .4rem .5rem;
           border-bottom: 1px solid var(--vscode-panel-border); }
  .chip { white-space: nowrap; font-size: .85em; border-radius: 999px; }
  .chip .score { margin-left: .35rem; font-variant-numeric: tabular-nums; opacity: .8; }
  .chip.good { border-color: var(--vscode-testing-iconPassed); }
  .chip.fair { border-color: var(--vscode-editorWarning-foreground); }
  .chip.poor { border-color: var(--vscode-editorError-foreground); }
  .chip.selected { outline: 1px solid var(--vscode-focusBorder); }
  .frame { flex: 1; display: flex; justify-content: center; overflow: auto; background: #f4f4f4; }
  iframe { width: 100%; max-width: 700px; height: 100%; border: 0; background: #ffffff; }
  .note { padding: .35rem .5rem; font-size: .85em; opacity: .8; }
</style>
</head>
<body>
  <div class="bar">
    <select id="client" title="Email client">${clientOptions(data.clientId)}</select>
    <button id="dark" aria-pressed="${data.darkMode}"${darkDisabled} title="${escapeAttribute(darkTitle)}">Dark mode</button>
    <button id="images" aria-pressed="${data.loadRemoteImages}" title="Remote images are off by default so previewing an email doesn't fire its tracking pixels">Remote images</button>
    <span class="note" id="warnings">${data.warningCount} issue${data.warningCount === 1 ? "" : "s"} in this client</span>
  </div>
  <div class="chips">${scoreChips(data.scores, data.clientId)}</div>
  <div class="frame">
    <iframe id="email" sandbox referrerpolicy="no-referrer" title="Email preview"
            srcdoc="${escapeAttribute(data.html)}"></iframe>
  </div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  document.getElementById("client").addEventListener("change", (e) => {
    vscode.postMessage({ type: "selectClient", clientId: e.target.value });
  });
  document.getElementById("dark").addEventListener("click", () => vscode.postMessage({ type: "toggleDark" }));
  document.getElementById("images").addEventListener("click", () => vscode.postMessage({ type: "toggleImages" }));
  for (const chip of document.querySelectorAll(".chip")) {
    chip.addEventListener("click", () => {
      vscode.postMessage({ type: "selectClient", clientId: chip.dataset.client });
    });
  }
  window.addEventListener("message", (event) => {
    const message = event.data;
    if (message.type !== "render") return;
    // Only the email and the counts change on a keystroke; replacing the whole
    // document would lose the reader's scroll position.
    document.getElementById("email").srcdoc = message.html;
    document.getElementById("warnings").textContent =
      message.warningCount + " issue" + (message.warningCount === 1 ? "" : "s") + " in this client";
    document.querySelector(".chips").innerHTML = message.chips;
    for (const chip of document.querySelectorAll(".chip")) {
      chip.addEventListener("click", () => {
        vscode.postMessage({ type: "selectClient", clientId: chip.dataset.client });
      });
    }
  });
</script>
</body>
</html>`;
}
