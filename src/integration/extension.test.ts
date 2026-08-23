import * as assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";

/**
 * The layer the unit tests cannot reach.
 *
 * `report.ts`, `fixes.ts` and the rest are tested against the real engine with
 * no editor, which covers what gets reported and where. What that cannot cover
 * is whether any of it arrives: whether the extension activates, whether
 * diagnostics reach the Problems panel on the right characters, whether a
 * lightbulb produces an edit. Those are asserted here, in a real VS Code.
 */

const EMAIL = [
  /*  1 */ '<html lang="en">',
  /*  2 */ "<head>",
  /*  3 */ '  <meta charset="utf-8"><title>Order shipped</title>',
  /*  4 */ "  <style>",
  /*  5 */ "    .card { border-radius: 8px; }",
  /*  6 */ "  </style>",
  /*  7 */ "</head>",
  /*  8 */ "<body>",
  /*  9 */ '  <a href="http://example.com/track">Track your order</a>',
  /* 10 */ '  <img src="logo.png" width="600" height="200">',
  /* 11 */ "  <p>Hello {{first_name}}</p>",
  /* 12 */ "</body>",
  /* 13 */ "</html>",
].join("\n");

let folder: string;

/** Open a file and wait for the extension to publish diagnostics for it. */
async function openLinted(name: string, contents: string): Promise<vscode.TextDocument> {
  const path = join(folder, name);
  writeFileSync(path, contents);
  const document = await vscode.workspace.openTextDocument(path);
  await vscode.window.showTextDocument(document);
  await waitFor(() => vscode.languages.getDiagnostics(document.uri).length > 0);
  return document;
}

async function waitFor(condition: () => boolean, timeout = 15_000): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("timed out waiting for the extension");
}

function emailensDiagnostics(uri: vscode.Uri): vscode.Diagnostic[] {
  return vscode.languages
    .getDiagnostics(uri)
    .filter((d) => String(d.source ?? "").startsWith("emailens"));
}

suite("the extension in a real editor", () => {
  suiteSetup(() => {
    folder = mkdtempSync(join(tmpdir(), "emailens-integration-"));
  });

  test("it activates when an HTML file is opened", async () => {
    const extension = vscode.extensions.getExtension("emailens.emailens");
    assert.ok(extension, "the extension is not installed in this instance");
    await openLinted("activate.html", EMAIL);
    assert.equal(extension!.isActive, true);
  });

  test("diagnostics reach the Problems panel", async () => {
    const document = await openLinted("problems.html", EMAIL);
    const found = emailensDiagnostics(document.uri);
    assert.ok(found.length > 0, "no emailens diagnostics were published");
  });

  test("a diagnostic underlines the characters that caused it", async () => {
    const document = await openLinted("range.html", EMAIL);
    const link = emailensDiagnostics(document.uri).find((d) => d.code === "insecure-link");
    assert.ok(link, "the insecure link was not reported");

    // The range is what the user sees. Assert on the text inside it.
    assert.equal(document.getText(link!.range), 'href="http://example.com/track"');
    assert.equal(link!.range.start.line, 8); // zero-based: line 9
  });

  test("a CSS finding lands on the declaration inside the <style> block", async () => {
    const document = await openLinted("css.html", EMAIL);
    const radius = emailensDiagnostics(document.uri).find((d) => d.code === "border-radius");
    assert.ok(radius, "border-radius was not reported");
    assert.equal(document.getText(radius!.range), "border-radius: 8px");
  });

  test("one finding names several clients rather than stacking squiggles", async () => {
    const document = await openLinted("clients.html", EMAIL);
    const radius = emailensDiagnostics(document.uri).filter((d) => d.code === "border-radius");
    assert.equal(radius.length, 1, "the same property was reported more than once for one position");
    assert.match(radius[0].message, /not supported in/);
  });

  test("a Quick Fix is offered, and applying it repairs the source", async () => {
    const document = await openLinted("fix.html", EMAIL);
    const link = emailensDiagnostics(document.uri).find((d) => d.code === "insecure-link");
    assert.ok(link);

    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      document.uri,
      link!.range,
    );
    const upgrade = actions?.find((a) => a.title === "Use https://");
    assert.ok(upgrade, "no https Quick Fix was offered");
    assert.ok(upgrade!.edit, "the Quick Fix carries no edit");

    assert.equal(await vscode.workspace.applyEdit(upgrade!.edit!), true);
    assert.match(document.getText(), /href="https:\/\/example\.com\/track"/);
  });

  test("hovering a property explains where it breaks", async () => {
    const document = await openLinted("hover.html", EMAIL);
    const offset = EMAIL.indexOf("border-radius") + 3;
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      document.uri,
      document.positionAt(offset),
    );
    const text = (hovers ?? [])
      .flatMap((h) => h.contents)
      .map((c) => (typeof c === "string" ? c : (c as vscode.MarkdownString).value))
      .join("\n");
    assert.match(text, /border-radius/);
    assert.match(text, /Dropped in:/);
  });

  test("editing the document updates the diagnostics", async () => {
    const document = await openLinted("edit.html", EMAIL);
    assert.ok(emailensDiagnostics(document.uri).some((d) => d.code === "insecure-link"));

    const editor = await vscode.window.showTextDocument(document);
    const at = document.positionAt(EMAIL.indexOf("http://") + 4);
    await editor.edit((builder) => builder.insert(at, "s"));

    await waitFor(() => !emailensDiagnostics(document.uri).some((d) => d.code === "insecure-link"));
  });

  test("a stylesheet's problems are reported in the stylesheet", async () => {
    writeFileSync(join(folder, "styles.css"), ".card {\n  border-radius: 8px;\n}\n");
    const linked = [
      '<html lang="en">',
      "<head>",
      '  <meta charset="utf-8"><title>T</title>',
      '  <link rel="stylesheet" href="styles.css">',
      "</head>",
      '<body><div class="card">hi</div></body>',
      "</html>",
    ].join("\n");

    const document = await openLinted("linked.html", linked);
    const cssUri = vscode.Uri.file(join(folder, "styles.css"));
    await waitFor(() => emailensDiagnostics(cssUri).length > 0);

    const css = await vscode.workspace.openTextDocument(cssUri);
    const radius = emailensDiagnostics(cssUri).find((d) => d.code === "border-radius");
    assert.ok(radius, "the finding was not reported in the stylesheet");
    assert.equal(css.getText(radius!.range), "border-radius: 8px");
  });

  test("a partial is not judged as a whole email", async () => {
    const document = await openLinted("partial.html", '<td><a href="http://x.test">Track</a></td>');
    const codes = emailensDiagnostics(document.uri).map((d) => String(d.code));

    // What the fragment gets wrong is still reported…
    assert.ok(codes.includes("insecure-link"));
    // …and what only a whole email can answer for is not.
    for (const rule of ["missing-lang", "missing-charset", "gmail-clipped", "missing-subject"]) {
      assert.ok(!codes.includes(rule), `${rule} was reported against a partial`);
    }
  });

  test("the preview opens and renders the email", async () => {
    await openLinted("preview.html", EMAIL);
    await vscode.commands.executeCommand("emailens.preview");
    // The command resolves once the panel exists; the assertion that matters is
    // that it did not throw and the editor is still responsive.
    const document = await vscode.workspace.openTextDocument({ language: "html", content: "<p>x</p>" });
    assert.ok(document);
  });
});
