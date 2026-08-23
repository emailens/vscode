import * as assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

/**
 * The rule a diagnostic is for.
 *
 * Findings with a caniemail page carry `code` as `{ value, target }` so the
 * Problems panel can link it; the rest carry a bare string. Comparing against
 * `d.code` directly matches only half of them.
 */
function codeOf(d: vscode.Diagnostic): string {
  const code = d.code;
  if (code && typeof code === "object" && "value" in code) return String(code.value);
  return String(code ?? "");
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
    const link = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "insecure-link");
    assert.ok(link, "the insecure link was not reported");

    // The range is what the user sees. Assert on the text inside it.
    assert.equal(document.getText(link!.range), 'href="http://example.com/track"');
    assert.equal(link!.range.start.line, 8); // zero-based: line 9
  });

  test("a CSS finding lands on the declaration inside the <style> block", async () => {
    const document = await openLinted("css.html", EMAIL);
    const radius = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "border-radius");
    assert.ok(radius, "border-radius was not reported");
    assert.equal(document.getText(radius!.range), "border-radius: 8px");
  });

  test("one finding names several clients rather than stacking squiggles", async () => {
    const document = await openLinted("clients.html", EMAIL);
    const radius = emailensDiagnostics(document.uri).filter((d) => codeOf(d) === "border-radius");
    assert.equal(radius.length, 1, "the same property was reported more than once for one position");
    assert.match(radius[0].message, /not supported in/);
  });

  test("a Quick Fix is offered, and applying it repairs the source", async () => {
    const document = await openLinted("fix.html", EMAIL);
    const link = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "insecure-link");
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
    assert.ok(emailensDiagnostics(document.uri).some((d) => codeOf(d) === "insecure-link"));

    const editor = await vscode.window.showTextDocument(document);
    const at = document.positionAt(EMAIL.indexOf("http://") + 4);
    await editor.edit((builder) => builder.insert(at, "s"));

    await waitFor(() => !emailensDiagnostics(document.uri).some((d) => codeOf(d) === "insecure-link"));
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
    const radius = emailensDiagnostics(cssUri).find((d) => codeOf(d) === "border-radius");
    assert.ok(radius, "the finding was not reported in the stylesheet");
    assert.equal(css.getText(radius!.range), "border-radius: 8px");
  });

  test("a partial is not judged as a whole email", async () => {
    const document = await openLinted("partial.html", '<td><a href="http://x.test">Track</a></td>');
    const codes = emailensDiagnostics(document.uri).map((d) => codeOf(d));

    // What the fragment gets wrong is still reported…
    assert.ok(codes.includes("insecure-link"));
    // …and what only a whole email can answer for is not.
    for (const rule of ["missing-lang", "missing-charset", "gmail-clipped", "missing-subject"]) {
      assert.ok(!codes.includes(rule), `${rule} was reported against a partial`);
    }
  });

  test("the preview opens as a webview panel beside the editor", async () => {
    await openLinted("preview.html", EMAIL);
    await vscode.commands.executeCommand("emailens.preview");
    await waitFor(() => previewTab() !== undefined);

    const tab = previewTab()!;
    // The title names the client being rendered, which is the whole point of it.
    assert.match(tab.label, /^Preview — /);
    assert.ok(tab.input instanceof vscode.TabInputWebview, "the preview is not a webview");
    assert.notEqual(tab.group.viewColumn, vscode.ViewColumn.One, "it opened over the editor");
  });

  test("the preview follows the email you switch to", async () => {
    await openLinted("first.html", EMAIL);
    await vscode.commands.executeCommand("emailens.preview");
    await waitFor(() => previewTab() !== undefined);

    const second = await openLinted("second.html", EMAIL.replace("Track your order", "Second"));
    await vscode.window.showTextDocument(second, vscode.ViewColumn.One);
    // It should still be showing something, rather than closing or erroring.
    await waitFor(() => previewTab() !== undefined);
    assert.ok(previewTab());
  });

  test("fixing everything empties the Problems panel for that file", async () => {
    // The complement of reporting: diagnostics have to be withdrawn, not just
    // added. Closing the editor would be the other way to test this, but VS
    // Code keeps a TextDocument alive after its editors close and disposes it
    // whenever it likes, so that timing is not something to assert on.
    const document = await openLinted("cleanup.html", EMAIL);
    assert.ok(emailensDiagnostics(document.uri).length > 0);

    const clean = [
      '<html lang="en">',
      '<head><meta charset="utf-8"><title>Order shipped</title></head>',
      "<body>",
      '  <p style="color:#1a1a1a">Your order shipped on Tuesday and is on its way to you now.</p>',
      '  <a href="https://example.com/track" style="color:#1a1a1a">Track your order</a>',
      '  <a href="https://example.com/unsubscribe" style="color:#1a1a1a">Unsubscribe</a>',
      "  <address>1 Main St, Springfield</address>",
      "</body>",
      "</html>",
    ].join("\n");

    const editor = await vscode.window.showTextDocument(document);
    await editor.edit((builder) =>
      builder.replace(new vscode.Range(0, 0, document.lineCount, 0), clean),
    );

    // Every error and warning goes. Info-level notes can remain: properties
    // with partial support in some client are a fact about the email, not
    // something to fix, and an email with none of them barely exists.
    //
    // Writing this fixture is instructive. An earlier version added a preheader
    // as `<div style="display:none">`, which the spam scorer reports as hidden
    // text — correctly: the real preheader idiom carries `max-height:0`,
    // `overflow:hidden` and `mso-hide:all`, and the engine exempts that one.
    await waitFor(
      () =>
        emailensDiagnostics(document.uri).every(
          (d) => d.severity === vscode.DiagnosticSeverity.Information,
        ),
      20_000,
    );

    const remaining = emailensDiagnostics(document.uri);
    for (const rule of ["insecure-link", "img-missing-alt", "unresolved-variable", "border-radius"]) {
      assert.ok(!remaining.some((d) => codeOf(d) === rule), `${rule} survived the rewrite`);
    }
  });

  test("removing a stylesheet link clears the diagnostics it put in the stylesheet", async () => {
    // Diagnostics published onto another file have to be withdrawn when they
    // stop applying, or a stale squiggle sits in the CSS with nothing to
    // explain it.
    writeFileSync(join(folder, "stale.css"), ".card {\n  border-radius: 8px;\n}\n");
    const linked = [
      '<html lang="en">',
      '<head><meta charset="utf-8"><title>T</title>',
      '  <link rel="stylesheet" href="stale.css">',
      "</head>",
      '<body><div class="card">hi</div></body>',
      "</html>",
    ].join("\n");

    const document = await openLinted("stale.html", linked);
    const cssUri = vscode.Uri.file(join(folder, "stale.css"));
    await waitFor(() => emailensDiagnostics(cssUri).length > 0);

    const editor = await vscode.window.showTextDocument(document);
    const line = document.lineAt(2);
    await editor.edit((builder) => builder.delete(line.rangeIncludingLineBreak));

    await waitFor(() => emailensDiagnostics(cssUri).length === 0);
  });

  test("linting the same document repeatedly does not duplicate diagnostics", async () => {
    const document = await openLinted("repeat.html", EMAIL);
    const before = emailensDiagnostics(document.uri).length;

    for (let i = 0; i < 3; i++) {
      await vscode.commands.executeCommand("emailens.lintDocument");
    }
    await new Promise((resolve) => setTimeout(resolve, 500));

    assert.equal(emailensDiagnostics(document.uri).length, before);
  });

  test("a setting change re-lints the open documents", async () => {
    const document = await openLinted("settings.html", EMAIL);
    const config = vscode.workspace.getConfiguration("emailens");
    assert.ok(emailensDiagnostics(document.uri).some((d) => codeOf(d) === "border-radius"));

    try {
      // border-radius is fine in Gmail, so narrowing to it must remove the
      // finding — and must do so without the file being touched.
      await config.update("clients", ["gmail-web"], vscode.ConfigurationTarget.Global);
      await waitFor(() => !emailensDiagnostics(document.uri).some((d) => codeOf(d) === "border-radius"));
    } finally {
      await config.update("clients", undefined, vscode.ConfigurationTarget.Global);
    }
    await waitFor(() => emailensDiagnostics(document.uri).some((d) => codeOf(d) === "border-radius"));
  });

  test("a rule can be demoted or switched off without losing its category", async () => {
    // The point of the setting: a team that cannot fix every `info` today
    // should not have to switch accessibility off to stop seeing them.
    const settings = vscode.workspace.getConfiguration("emailens");
    const document = await openLinted("severity.html", EMAIL);

    const before = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "insecure-link");
    assert.ok(before);
    assert.notEqual(before!.severity, vscode.DiagnosticSeverity.Error);
    const otherLinkFindings = emailensDiagnostics(document.uri).filter(
      (d) => String(d.source).startsWith("emailens") && codeOf(d) !== "insecure-link",
    ).length;

    try {
      await settings.update("rules", { "insecure-link": "error" }, true);
      await waitFor(() =>
        emailensDiagnostics(document.uri).some(
          (d) => codeOf(d) === "insecure-link" && d.severity === vscode.DiagnosticSeverity.Error,
        ),
      );

      await settings.update("rules", { "insecure-link": "off" }, true);
      await waitFor(() =>
        emailensDiagnostics(document.uri).every((d) => codeOf(d) !== "insecure-link"),
      );
      // And only that rule went: the rest of its category is still reported.
      assert.equal(
        emailensDiagnostics(document.uri).filter((d) => codeOf(d) !== "insecure-link").length,
        otherLinkFindings,
      );
    } finally {
      await settings.update("rules", undefined, true);
      await waitFor(() =>
        emailensDiagnostics(document.uri).some((d) => codeOf(d) === "insecure-link"),
      );
    }
  });

  test("skipped checks disappear from the Problems panel", async () => {
    const document = await openLinted("skip.html", EMAIL);
    const config = vscode.workspace.getConfiguration("emailens");
    assert.ok(emailensDiagnostics(document.uri).some((d) => d.source?.includes("template-vars")));

    try {
      await config.update("skip", ["templateVariables"], vscode.ConfigurationTarget.Global);
      await waitFor(() =>
        !emailensDiagnostics(document.uri).some((d) => d.source?.includes("template-vars")),
      );
      // …and the rest of the checks keep running.
      assert.ok(emailensDiagnostics(document.uri).some((d) => codeOf(d) === "insecure-link"));
    } finally {
      await config.update("skip", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test("the occurrence cap limits how many elements one rule underlines", async () => {
    const many = ["<body>", ...Array.from({ length: 12 }, () => '  <div style="border-radius:4px">x</div>'), "</body>"].join("\n");
    const config = vscode.workspace.getConfiguration("emailens");

    try {
      await config.update("maxOccurrencesPerRule", 3, vscode.ConfigurationTarget.Global);
      const document = await openLinted("cap.html", many);
      await waitFor(
        () => emailensDiagnostics(document.uri).filter((d) => codeOf(d) === "border-radius").length === 3,
      );
    } finally {
      await config.update("maxOccurrencesPerRule", undefined, vscode.ConfigurationTarget.Global);
    }
  });

  test("a rule with a caniemail page links to it from the Problems panel", async () => {
    // The dead-string problem: `border-radius` said nothing about where to
    // read why Outlook drops it. VS Code renders the object form of `code` as
    // a link, which is where every other linter sends people.
    const document = await openLinted("caniemail-link.html", EMAIL);
    const radius = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "border-radius");
    assert.ok(radius);
    assert.equal(typeof radius!.code, "object");
    const code = radius!.code as { value: string; target: vscode.Uri };
    assert.equal(code.value, "border-radius");
    assert.equal(code.target.toString(), "https://www.caniemail.com/features/css-border-radius/");
  });

  test("a rule of ours, with no caniemail page, stays a plain string", async () => {
    // `insecure-link` is our rule, not a caniemail feature. A link to a 404 is
    // worse than no link, so it gets none — and the code stays the string that
    // a task matcher or a `--json` consumer would expect.
    const document = await openLinted("caniemail-unlinked.html", EMAIL);
    const link = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "insecure-link");
    assert.ok(link);
    assert.equal(typeof link!.code, "string");
  });

  test("a linked finding still gets its actions", async () => {
    // The failure mode of changing the shape of `code`: everything that
    // dispatches on the rule name silently stops matching, and the lightbulb
    // quietly empties. Nothing catches that except asking for the actions on a
    // finding whose code is now an object.
    //
    // No rule is both a caniemail feature and mechanically repairable — the
    // repairs are all for our own rule ids — so this checks the two actions a
    // linked finding does get: the engine's snippet, dispatched by rule name,
    // and the ignore comment, which writes the rule name into the file.
    const document = await openLinted("caniemail-actions.html", EMAIL);
    const found = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "border-radius");
    assert.ok(found);
    assert.equal(typeof found!.code, "object", "this finding is supposed to be a linked one");

    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      document.uri,
      found!.range,
    );
    assert.ok(
      actions?.some((a) => a.title === "Ignore border-radius on this line"),
      "the ignore action was lost when the code became an object",
    );
    // Not the engine's snippet: a finding merged across clients carries
    // "2 clients" as its source rather than a client id, so the snippet lookup
    // never matches. That predates this change and is tracked separately
    // (emailens/vscode#16); asserting it here would be asserting the bug.
  });

  test("a stylesheet finding says which email pulled it in", async () => {
    // Open `styles.css` on its own and the Problems panel was a list of email
    // problems with no email in sight. This is what relatedInformation is for.
    const css = join(folder, "related.css");
    writeFileSync(css, ".card { border-radius: 8px; }\n");
    const document = await openLinted(
      "related.html",
      `<html lang="en"><head><meta charset="utf-8"><title>t</title><link rel="stylesheet" href="related.css"></head><body>\n<div class="card">x</div>\n</body></html>`,
    );
    const cssUri = vscode.Uri.file(css);
    await waitFor(() => emailensDiagnostics(cssUri).length > 0);

    const found = emailensDiagnostics(cssUri).find((d) => codeOf(d) === "border-radius");
    assert.ok(found, "no finding in the stylesheet");
    assert.ok(found!.relatedInformation?.length, "the stylesheet finding names no email");
    assert.match(found!.relatedInformation![0].message, /related\.html/);
    assert.equal(
      found!.relatedInformation![0].location.uri.toString(),
      document.uri.toString(),
    );

    // And a finding in the email itself does not carry one — there is nowhere
    // else to point, and an empty breadcrumb is noise.
    const inEmail = emailensDiagnostics(document.uri);
    for (const d of inEmail) assert.ok(!d.relatedInformation?.length);
  });

  suite("fixing everything at once", () => {
    // `source.fixAll.emailens` is what `editor.codeActionsOnSave` names, and
    // it is how ESLint and Stylelint actually get used. An email with fifteen
    // `http://` links is fifteen lightbulbs otherwise, which is the point at
    // which people stop clicking.

    /** An email with several independently repairable problems. */
    const MESSY = [
      "<html>",
      '<head><title>Sale</title></head>',
      "<body>",
      '  <a href="http://one.example/a">One</a>',
      '  <a href="http://two.example/b">Two</a>',
      '  <a href="http://three.example/c">Three</a>',
      "</body>",
      "</html>",
    ].join("\n");

    test("one action repairs every mechanical finding in the file", async () => {
      const document = await openLinted("fixall.html", MESSY);
      const before = emailensDiagnostics(document.uri).filter(
        (d) => codeOf(d) === "insecure-link",
      ).length;
      assert.ok(before >= 3, `expected several insecure links, got ${before}`);

      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        new vscode.Range(0, 0, document.lineCount, 0),
        "source.fixAll",
      );
      const all = actions?.find((a) => a.title === "Fix all Emailens problems");
      assert.ok(all?.edit, "no fix-all action was offered for source.fixAll");

      assert.equal(await vscode.workspace.applyEdit(all!.edit!), true);
      const text = document.getText();
      assert.ok(!text.includes("http://"), `an http:// link survived: ${text}`);
      assert.equal((text.match(/https:\/\//g) ?? []).length, 3);
    });

    test("it is not offered when the request is only for quick fixes", async () => {
      // Otherwise it would appear as a repair for a single diagnostic and
      // change lines the author was not looking at.
      const document = await openLinted("fixall-scope.html", MESSY);
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        new vscode.Range(3, 0, 3, 40),
        "quickfix",
      );
      assert.ok(actions?.length, "no quick fixes at all");
      assert.equal(
        actions!.filter((a) => a.title === "Fix all Emailens problems").length,
        0,
      );
    });

    test("the command does the same thing, and running it twice changes nothing", async () => {
      // Idempotence is where an off-by-one in the ranges shows up: a second
      // pass that edits anything is a pass that was applying the wrong offsets.
      const document = await openLinted("fixall-twice.html", MESSY);
      await vscode.window.showTextDocument(document);

      await vscode.commands.executeCommand("emailens.fixAll");
      await waitFor(() => !document.getText().includes("http://"));
      const once = document.getText();

      await waitFor(() => emailensDiagnostics(document.uri).length >= 0);
      await vscode.commands.executeCommand("emailens.fixAll");
      assert.equal(document.getText(), once);
    });

    test("repairs competing for the same spot do not poison the batch", async () => {
      // This `<img>` attracts three separate zero-width inserts at the same
      // offset — `img-missing-alt`, `missing-alt` and `missing-display-block`
      // all anchor just after the tag name. A WorkspaceEdit is rejected whole
      // if its edits collide, so allowing all three would take the unrelated
      // `http://` repair down with them. One lands; the rest are still there
      // for the next pass.
      const document = await openLinted(
        "fixall-overlap.html",
        `<html><head><title>t</title></head><body>\n<img src="a.png">\n<a href="http://x.example/y">x</a>\n</body></html>`,
      );

      const fixAll = async () => {
        const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
          "vscode.executeCodeActionProvider",
          document.uri,
          new vscode.Range(0, 0, document.lineCount, 0),
          "source.fixAll",
        );
        const all = actions?.find((a) => a.title === "Fix all Emailens problems");
        if (!all?.edit) return false;
        assert.equal(await vscode.workspace.applyEdit(all.edit), true, "the batch was rejected");
        return true;
      };

      assert.equal(await fixAll(), true);
      // The unrelated repair went through rather than being lost to the collision.
      assert.ok(!document.getText().includes("http://"), "the insecure link survived");
      assert.equal((document.getText().match(/alt=/g) ?? []).length, 1, "alt was inserted twice");

      // And the ones that stood down are applied on the next pass rather than
      // dropped for good — but only once the file has actually been re-linted.
      // Running fix-all again against positions from before the last edit is
      // the stale case, and there every repair correctly declines: the offsets
      // no longer point at the tags they described. Waiting for the re-lint is
      // what `editor.codeActionsOnSave` gets for free by running on save.
      await waitFor(() =>
        emailensDiagnostics(document.uri).every((d) => codeOf(d) !== "img-missing-alt"),
      );
      assert.equal(await fixAll(), true, "nothing left to fix after one pass");

      const text = document.getText();
      assert.match(text, /display:block/);
      assert.equal((text.match(/alt=/g) ?? []).length, 1);
      assert.equal((text.match(/lang=/g) ?? []).length, 1);
      assert.equal((text.match(/charset=/g) ?? []).length, 1);
    });

    test("a second pass against stale positions declines rather than guessing", async () => {
      // The safety property underneath the one above. `editor.codeActionsOnSave`
      // fires the fix and the re-lint off the same save, so a repair can be
      // handed a position from before the previous edit. Every one of them
      // checks the text it is about to change and backs out if it has moved;
      // the alternative is an edit landing in the middle of an attribute.
      const document = await openLinted(
        "fixall-stale.html",
        `<html><head><title>t</title></head><body>\n<img src="a.png">\n<a href="http://x.example/y">x</a>\n</body></html>`,
      );
      const fixAll = async () => {
        const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
          "vscode.executeCodeActionProvider",
          document.uri,
          new vscode.Range(0, 0, document.lineCount, 0),
          "source.fixAll",
        );
        const all = actions?.find((a) => a.title === "Fix all Emailens problems");
        if (!all?.edit) return false;
        return vscode.workspace.applyEdit(all.edit);
      };

      assert.equal(await fixAll(), true);
      const once = document.getText();
      // Immediately again, with no chance for a re-lint in between.
      await fixAll();
      assert.equal(document.getText(), once, "a stale pass edited the document");
    });

    test("a file with nothing mechanical to fix offers no action", async () => {
      const document = await openLinted(
        "fixall-clean.html",
        `<html lang="en"><head><meta charset="utf-8"><title>t</title></head><body>\n<p style="border-radius:8px">x</p>\n</body></html>`,
      );
      assert.ok(emailensDiagnostics(document.uri).length > 0, "no findings at all");
      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        new vscode.Range(0, 0, document.lineCount, 0),
        "source.fixAll",
      );
      assert.equal(
        (actions ?? []).filter((a) => a.title === "Fix all Emailens problems").length,
        0,
        "offered a fix-all with nothing to fix",
      );
    });
  });

  suite("turning a finding off from inside the file", () => {
    // The escape hatch. Without one the only controls are "skip this whole
    // category for the whole project" and "exclude this file", so a single
    // disagreement costs a class of checks — and a panel you cannot silence is
    // one people stop reading.

    /** Wait for the diagnostics to settle after an edit that removes some. */
    async function relintedTo(document: vscode.TextDocument, gone: string): Promise<void> {
      await waitFor(() => !emailensDiagnostics(document.uri).some((d) => codeOf(d) === gone));
    }

    test("a disable-next-line comment removes exactly that finding", async () => {
      const document = await openLinted("silence.html", EMAIL);
      const before = emailensDiagnostics(document.uri);
      assert.ok(before.some((d) => codeOf(d) === "insecure-link"));
      const others = before.filter((d) => codeOf(d) !== "insecure-link").length;
      assert.ok(others > 0, "nothing else to check survives");

      const edit = new vscode.WorkspaceEdit();
      edit.insert(
        document.uri,
        new vscode.Position(8, 0),
        "  <!-- emailens-disable-next-line insecure-link -->\n",
      );
      assert.equal(await vscode.workspace.applyEdit(edit), true);
      await relintedTo(document, "insecure-link");

      const after = emailensDiagnostics(document.uri);
      assert.equal(after.filter((d) => codeOf(d) === "insecure-link").length, 0);
      // And only that one: a directive that quietly took the rest with it
      // would be worse than none.
      assert.equal(after.filter((d) => codeOf(d) !== "insecure-link").length, others);
    });

    test("a CSS comment works inside a style block, where an HTML one would not", async () => {
      const document = await openLinted("silence-css.html", EMAIL);
      assert.ok(emailensDiagnostics(document.uri).some((d) => codeOf(d) === "border-radius"));

      const edit = new vscode.WorkspaceEdit();
      edit.insert(
        document.uri,
        new vscode.Position(4, 0),
        "    /* emailens-disable-next-line border-radius */\n",
      );
      assert.equal(await vscode.workspace.applyEdit(edit), true);
      await relintedTo(document, "border-radius");
      assert.equal(
        emailensDiagnostics(document.uri).filter((d) => codeOf(d) === "border-radius").length,
        0,
      );
    });

    test("the Quick Fix writes a comment that actually silences the finding", async () => {
      // The whole loop, end to end: the action is offered, its edit applies,
      // and the finding it named is gone on the next lint. Anything less and
      // the button appears to work.
      const document = await openLinted("silence-fix.html", EMAIL);
      const link = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "insecure-link");
      assert.ok(link);

      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        link!.range,
      );
      const ignore = actions?.find((a) => a.title === "Ignore insecure-link on this line");
      assert.ok(ignore, "no ignore action was offered");
      assert.ok(ignore!.edit);

      assert.equal(await vscode.workspace.applyEdit(ignore!.edit!), true);
      await relintedTo(document, "insecure-link");
      assert.equal(
        emailensDiagnostics(document.uri).filter((d) => codeOf(d) === "insecure-link").length,
        0,
      );
      assert.match(document.getText(), /<!-- emailens-disable-next-line insecure-link -->/);
    });

    test("the Quick Fix inside a style block writes CSS, not HTML", async () => {
      const document = await openLinted("silence-fix-css.html", EMAIL);
      const radius = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "border-radius");
      assert.ok(radius);

      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        radius!.range,
      );
      const ignore = actions?.find((a) => a.title.startsWith("Ignore border-radius"));
      assert.ok(ignore?.edit);

      assert.equal(await vscode.workspace.applyEdit(ignore!.edit!), true);
      await relintedTo(document, "border-radius");
      // An HTML comment here is a CSS syntax error: the fix would break the
      // file it was inserted to repair.
      assert.match(document.getText(), /\/\* emailens-disable-next-line border-radius \*\//);
      assert.equal(
        emailensDiagnostics(document.uri).filter((d) => codeOf(d) === "border-radius").length,
        0,
      );
    });

    test("a finding with no position is silenced by disable-file, and offered that", async () => {
      // Document-level rules sit at 0,0 and have no line to point at, so the
      // line-scoped comment cannot reach them and the action must not pretend
      // otherwise.
      const document = await openLinted("silence-doc.html", EMAIL);
      const doc = emailensDiagnostics(document.uri).find((d) => d.range.isEmpty);
      assert.ok(doc, "no positionless finding in the fixture");
      const rule = codeOf(doc!);

      const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
        "vscode.executeCodeActionProvider",
        document.uri,
        doc!.range,
      );
      const ignore = actions?.find((a) => a.title === `Ignore ${rule} in this file`);
      assert.ok(ignore?.edit, `no file-scoped ignore offered for ${rule}`);

      assert.equal(await vscode.workspace.applyEdit(ignore!.edit!), true);
      await relintedTo(document, rule);
      assert.equal(emailensDiagnostics(document.uri).filter((d) => codeOf(d) === rule).length, 0);
    });

    test("removing the comment brings the finding back", async () => {
      // Suppression is a property of the text, not a decision remembered
      // somewhere. Deleting the comment has to undo it on the next lint.
      const document = await openLinted("silence-undo.html", EMAIL);
      const edit = new vscode.WorkspaceEdit();
      edit.insert(
        document.uri,
        new vscode.Position(8, 0),
        "  <!-- emailens-disable-next-line insecure-link -->\n",
      );
      await vscode.workspace.applyEdit(edit);
      await relintedTo(document, "insecure-link");

      const undo = new vscode.WorkspaceEdit();
      undo.delete(document.uri, new vscode.Range(8, 0, 9, 0));
      assert.equal(await vscode.workspace.applyEdit(undo), true);
      await waitFor(() =>
        emailensDiagnostics(document.uri).some((d) => codeOf(d) === "insecure-link"),
      );
    });
  });

  test("a document too large to analyse is skipped, not crashed on", async () => {
    // The engine refuses past 2MB; the extension has to notice rather than
    // throw inside an event handler and stop linting everything else. It also
    // has to say so: clearing the diagnostics and setting a status-bar item
    // leaves a file that looks clean to anyone reading the Problems panel.
    const huge = `<body><p>${"x".repeat(2 * 1024 * 1024 + 10)}</p></body>`;
    const path = join(folder, "huge.html");
    writeFileSync(path, huge);
    const document = await vscode.workspace.openTextDocument(path);
    await vscode.window.showTextDocument(document);
    await new Promise((resolve) => setTimeout(resolve, 1500));

    const found = emailensDiagnostics(document.uri);
    assert.equal(found.length, 1, `expected the explanation, got ${found.length} diagnostics`);
    assert.match(found[0].message, /skips this document/);

    // And a normal file opened afterwards still lints.
    const normal = await openLinted("after-huge.html", EMAIL);
    assert.ok(emailensDiagnostics(normal.uri).length > 0);
  });
});

/** The preview panel's tab, if it is open. */
function previewTab(): vscode.Tab | undefined {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .find((tab) => tab.label.startsWith("Preview"));
}

/**
 * MJML sources, compiled by the real MJML.
 *
 * The compiler comes from the workspace, so this links the repo's own copy
 * into the integration workspace's `node_modules` and checks that the bundled
 * extension found it, ran it, and reported findings from its output. The real
 * one rather than a stub: a stub of MJML is how the first version of this
 * feature shipped two bugs.
 */
suite("MJML templates in a real editor", () => {
  const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

  suiteSetup(() => {
    assert.ok(workspace, "the integration suite needs a workspace folder open");
    const link = join(workspace!, "node_modules", "mjml");
    mkdirSync(join(workspace!, "node_modules"), { recursive: true });
    rmSync(link, { recursive: true, force: true });
    symlinkSync(dirname(require.resolve("mjml/package.json")), link, "dir");
  });

  /** Open a file in the workspace folder and wait for diagnostics. */
  async function openInWorkspace(name: string, contents: string): Promise<vscode.TextDocument> {
    const path = join(workspace!, name);
    writeFileSync(path, contents);
    const document = await vscode.workspace.openTextDocument(path);
    await vscode.window.showTextDocument(document);
    await waitFor(() => vscode.languages.getDiagnostics(document.uri).length > 0);
    return document;
  }

  test("an .mjml file is linted through the workspace's compiler", async () => {
    // `1rem` is dropped by Outlook and Yahoo. It exists only in the template,
    // and the finding can only come from the compiled output — so seeing it
    // proves the whole path: activation on a non-HTML language, resolution of
    // the workspace's compiler, the compile, and the audit of its output.
    const document = await openInWorkspace(
      "welcome.mjml",
      `<mjml><mj-body><mj-section><mj-column>\n  <mj-text font-size="1rem">Hello</mj-text>\n</mj-column></mj-section></mj-body></mjml>`,
    );
    const found = emailensDiagnostics(document.uri);
    assert.ok(found.length > 0, "no diagnostics for the MJML template");
    assert.ok(
      found.some((d) => codeOf(d) === "font-size"),
      `expected a font-size finding, got: ${found.map((d) => codeOf(d)).join(", ")}`,
    );
  });

  test("MJML's own complaint about the template is reported, on its line", async () => {
    // Real MJML objects to `1rem` (it wants px) and compiles it anyway. The
    // complaint is the most template-specific advice available, and treating
    // it as a compile failure — which an earlier version did — would have
    // thrown away a working email instead.
    const document = await openInWorkspace(
      "validation.mjml",
      `<mjml><mj-body><mj-section><mj-column>\n  <mj-text font-size="1rem">Hello</mj-text>\n</mj-column></mj-section></mj-body></mjml>`,
    );
    const note = emailensDiagnostics(document.uri).find((d) => d.source === "emailens(mjml)");
    assert.ok(note, "MJML's validation note did not reach the Problems panel");
    assert.match(note!.message, /font-size/);
    assert.equal(note!.range.start.line, 1, "the note should sit on the mj-text line");
    assert.ok(!note!.message.includes(workspace!), "the note leaked an absolute path");
  });

  test("a finding says when its position is the file rather than the declaration", async () => {
    const document = await openInWorkspace(
      "unmapped.mjml",
      `<mjml><mj-body><mj-section><mj-column>\n  <mj-text>Hello</mj-text>\n</mj-column></mj-section></mj-body></mjml>`,
    );
    const found = emailensDiagnostics(document.uri);
    // Nothing in this template names a CSS property, so every finding comes
    // from generated markup and none of them may claim a position.
    const unmapped = found.filter((d) => d.message.includes("compiled output"));
    assert.ok(unmapped.length > 0, "expected the compiled-output caveat on unmapped findings");
    for (const d of unmapped) {
      assert.equal(d.range.start.line, 0);
      assert.equal(d.range.start.character, 0);
    }
  });

  test("a template whose output is too large says so, rather than nothing", async () => {
    // A few lines of MJML become kilobytes of tables, so a source well inside
    // the limit can compile to output well outside it. Before, `auditEmail`
    // threw into the output channel and the editor looked like it had found
    // nothing wrong.
    // ~11x expansion: 2400 columns is 190KB of MJML and 2.2MB of tables.
    const columns = Array.from(
      { length: 2400 },
      (_, i) => `<mj-column><mj-text>Cell number ${i} with some words in it</mj-text></mj-column>`,
    ).join("\n");
    const document = await openInWorkspace(
      "huge.mjml",
      `<mjml><mj-body><mj-section>\n${columns}\n</mj-section></mj-body></mjml>`,
    );
    const found = emailensDiagnostics(document.uri);
    assert.equal(found.length, 1, `expected one diagnostic, got ${found.length}`);
    assert.match(found[0].message, /once compiled/);
  });

  test("a template MJML cannot parse says so, once", async () => {
    // The honest outcome is one diagnostic carrying the compiler's own error,
    // not silence and not a wall of findings against markup nobody compiled.
    const document = await openInWorkspace("broken.mjml", "<p>this is not mjml</p>");
    const found = emailensDiagnostics(document.uri);
    assert.equal(found.length, 1, `expected one diagnostic, got ${found.length}`);
    assert.match(found[0].message, /mjml/i);
  });

  // The three providers below were registered against `{ language: "html" }`,
  // so none of them existed in the files MJML support was built for. VS Code
  // ships no MJML language, so an `.mjml` file is `plaintext` here unless a
  // third-party extension claims it — which is exactly why matching on the
  // language was the wrong key. Only a real editor can catch this: the unit
  // tests import the providers directly and never ask VS Code to find them.

  test("a Quick Fix is offered inside an .mjml file, in MJML's own syntax", async () => {
    const document = await openInWorkspace(
      "fixable.mjml",
      `<mjml><mj-body><mj-section><mj-column>\n  <mj-text><p style="word-break: break-word">Hi</p></mj-text>\n</mj-column></mj-section></mj-body></mjml>`,
    );
    const found = emailensDiagnostics(document.uri).find((d) => codeOf(d) === "word-break");
    assert.ok(found, "no word-break finding to offer a fix for");

    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>(
      "vscode.executeCodeActionProvider",
      document.uri,
      found!.range,
    );
    const copy = actions?.find((a) => a.title.startsWith("Copy fix:"));
    assert.ok(copy, "the code action provider is not attached to .mjml documents");

    // And the snippet is the MJML one. The engine keeps a per-framework
    // database; the provider used to ask for the HTML fix in every file, so a
    // template author was handed a `<td>` to paste into an `<mj-text>`.
    const snippet = String(copy!.command?.arguments?.[0] ?? "");
    assert.match(snippet, /<mj-/, `expected an MJML snippet, got: ${snippet.slice(0, 120)}`);
  });

  test("hovering a property inside an .mjml file explains where it breaks", async () => {
    const source = `<mjml><mj-body><mj-section><mj-column>\n  <mj-text><p style="border-radius: 8px">Hi</p></mj-text>\n</mj-column></mj-section></mj-body></mjml>`;
    const document = await openInWorkspace("hoverable.mjml", source);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      document.uri,
      document.positionAt(source.indexOf("border-radius") + 3),
    );
    const text = (hovers ?? [])
      .flatMap((h) => h.contents)
      .map((c) => (typeof c === "string" ? c : (c as vscode.MarkdownString).value))
      .join("\n");
    assert.match(text, /border-radius/, "the hover provider is not attached to .mjml documents");
    assert.match(text, /Dropped in:/);
  });

  test("the workspace is trusted, so the compiler is allowed to run", () => {
    // The gate the compile path now sits behind. Asserted rather than assumed:
    // if the harness ever opened the fixture folder in Restricted Mode, every
    // MJML test above would fail with a trust message instead of findings, and
    // this says which of the two went wrong.
    assert.equal(vscode.workspace.isTrusted, true);
  });

});
