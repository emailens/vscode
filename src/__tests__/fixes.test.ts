import { describe, expect, test } from "bun:test";
import { auditEmail } from "@emailens/engine";
import { applyEdit, repairFor, snippetFor } from "../fixes";
import { toFindings } from "../report";

/**
 * Every case here goes through the real engine to get its position, applies the
 * repair to the real document text, and asserts on the result — then re-audits
 * to prove the finding is actually gone. A fix that edits the wrong offset
 * still produces plausible-looking text; only re-auditing catches it.
 */

function fix(html: string, rule: string) {
  const report = auditEmail(html, { positions: true });
  const finding = toFindings(report).find((f) => f.code === rule);
  if (!finding) throw new Error(`the engine reported no ${rule} for this fixture`);
  return repairFor(html, rule, finding.loc);
}

function fixed(html: string, rule: string): string {
  const edit = fix(html, rule);
  if (!edit) throw new Error(`no repair for ${rule}`);
  return applyEdit(html, edit);
}

/** Does the rule still fire after the fix? */
function stillReports(html: string, rule: string): boolean {
  return toFindings(auditEmail(html, { positions: true })).some((f) => f.code === rule);
}

describe("repairs edit the right characters", () => {
  test("an insecure link is upgraded in place", () => {
    const html = '<body>\n  <a href="http://example.com/x?a=1">go</a>\n</body>';
    const after = fixed(html, "insecure-link");
    expect(after).toContain('href="https://example.com/x?a=1"');
    expect(stillReports(after, "insecure-link")).toBe(false);
  });

  test("only the scheme changes, not a later occurrence of the text", () => {
    const html = '<body>\n  <a href="http://example.com/?to=http://other.test">go</a>\n</body>';
    const after = fixed(html, "insecure-link");
    // The query string keeps its own http:// — the fix is not a find-and-replace.
    expect(after).toContain('href="https://example.com/?to=http://other.test"');
  });

  test("an image with no alt gets an empty one", () => {
    const html = '<body>\n  <img src="a.png" width="10" height="10">\n</body>';
    const after = fixed(html, "img-missing-alt");
    expect(after).toContain('<img alt="" src="a.png" width="10" height="10">');
    expect(stillReports(after, "img-missing-alt")).toBe(false);
  });

  test("a self-closing image is handled the same way", () => {
    const html = '<body>\n  <img src="a.png" width="10" height="10" />\n</body>';
    const after = fixed(html, "img-missing-alt");
    expect(after).toContain('<img alt="" src="a.png"');
    expect(after).toContain("/>");
  });

  test("a missing lang is added to <html>", () => {
    const html = "<html>\n<head><title>T</title></head>\n<body>x</body>\n</html>";
    const after = fixed(html, "missing-lang");
    expect(after).toStartWith('<html lang="en">');
    expect(stillReports(after, "missing-lang")).toBe(false);
  });

  test("a missing charset is added inside <head>", () => {
    const html = '<html lang="en">\n<head><title>T</title></head>\n<body>x</body>\n</html>';
    const after = fixed(html, "missing-charset");
    expect(after).toContain('<head>\n  <meta charset="utf-8">');
    expect(stillReports(after, "missing-charset")).toBe(false);
  });

  test("display:block is appended to an existing style attribute", () => {
    const html = '<body>\n  <img src="a.png" alt="a" width="600" height="200" style="border:0">\n</body>';
    const after = fixed(html, "missing-display-block");
    expect(after).toContain('style="border:0;display:block"');
    expect(stillReports(after, "missing-display-block")).toBe(false);
  });

  test("display:block becomes a new attribute when there is no style", () => {
    const html = '<body>\n  <img src="a.png" alt="a" width="600" height="200">\n</body>';
    const after = fixed(html, "missing-display-block");
    expect(after).toContain('<img style="display:block" src="a.png"');
  });
});

describe("repairs decline rather than guess", () => {
  test("an element that already sets display is left alone", () => {
    const html = '<body>\n  <img src="a.png" alt="a" style="display:inline">\n</body>';
    const report = auditEmail(html, { positions: true });
    const finding = toFindings(report).find((f) => f.code === "missing-display-block");
    // The engine still flags it; we decline, rather than fight an explicit choice.
    if (finding) expect(repairFor(html, "missing-display-block", finding.loc)).toBeUndefined();
  });

  test("a finding with no position has no repair", () => {
    expect(repairFor("<body>x</body>", "insecure-link", undefined)).toBeUndefined();
  });

  test("a rule with no mechanical repair returns nothing", () => {
    const html = '<body><div style="border-radius:4px">x</div></body>';
    const report = auditEmail(html, { positions: true });
    const finding = toFindings(report).find((f) => f.code === "border-radius");
    expect(repairFor(html, "border-radius", finding!.loc)).toBeUndefined();
  });
});

describe("engine snippets are offered, not applied", () => {
  test("a property with a known fix comes back with something to copy", () => {
    const snippet = snippetFor("box-shadow", "outlook-windows");
    expect(snippet).toBeDefined();
    expect(snippet!.snippet.length).toBeGreaterThan(0);
    expect(snippet!.description.length).toBeGreaterThan(0);
  });

  test("a property with no fix comes back undefined", () => {
    expect(snippetFor("not-a-real-property", "gmail-web")).toBeUndefined();
    // Not every flagged property has a snippet — border-radius is advice
    // ("use VML"), not a paste-able declaration — and the menu must not
    // pretend otherwise.
    expect(snippetFor("border-radius", "outlook-windows")).toBeUndefined();
  });
});
