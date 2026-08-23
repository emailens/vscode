import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditEmail } from "@emailens/engine";
import {
  COMPILE_TIMEOUT_MS,
  compileInWorkspace,
  formatOf,
  installHint,
  locateInSource,
  resolveCompiler,
} from "../compile";

/**
 * These build a real workspace on disk with a real (tiny) compiler in its
 * `node_modules`, because the thing worth testing is that we load the
 * *workspace's* compiler and honour its contract — not that a mock returns
 * what a mock was told to return. The real `mjml` is 60MB and would make the
 * suite a download; a stub that speaks its exact protocol proves the same
 * thing about our side of the boundary.
 */

let root: string;
let bare: string;

/** Write a fake npm package exporting `body` as CommonJS. */
function fakePackage(workspace: string, name: string, body: string) {
  const dir = join(workspace, "node_modules", ...name.split("/"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name, version: "1.0.0", main: "index.cjs" }),
  );
  writeFileSync(join(dir, "index.cjs"), body);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "emailens-ws-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "emails", version: "1.0.0" }));

  // mjml's real contract: a default-exported function returning
  // { html, errors }, where errors is how it reports malformed markup.
  fakePackage(
    root,
    "mjml",
    `module.exports = function mjml2html(source) {
       if (source.includes("<mj-broken")) {
         return { html: "", errors: [{ formattedMessage: "Line 3 of source: unknown tag mj-broken" }] };
       }
       if (source.includes("<mj-hang")) { return new Promise(() => {}); }
       const text = /<mj-text[^>]*>([\\s\\S]*?)<\\/mj-text>/.exec(source);
       const size = /font-size="([^"]+)"/.exec(source);
       return { html: '<html><body><table><tr><td style="font-size:' +
         (size ? size[1] : "13px") + '">' + (text ? text[1] : "") + '</td></tr></table></body></html>',
         errors: [] };
     };`,
  );

  fakePackage(
    root,
    "@maizzle/framework",
    `exports.render = async function render(source, options) {
       return { html: source.replace(/^---[\\s\\S]*?---\\s*/, "").replace("__CWD__", options.cwd) };
     };`,
  );

  bare = mkdtempSync(join(tmpdir(), "emailens-bare-"));
  writeFileSync(join(bare, "package.json"), JSON.stringify({ name: "bare", version: "1.0.0" }));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(bare, { recursive: true, force: true });
});

describe("what format is this file", () => {
  test("by extension", () => {
    expect(formatOf("/e/welcome.mjml", "<mjml></mjml>")).toBe("mjml");
    expect(formatOf("/e/welcome.html", "<html></html>")).toBe("html");
  });

  test("a Maizzle template is .html with front matter, so the content decides", () => {
    const maizzle = "---\ntitle: Welcome\n---\n<x-main><p>Hi</p></x-main>";
    expect(formatOf("/e/welcome.html", maizzle)).toBe("maizzle");
    // A horizontal rule in the body is not front matter.
    expect(formatOf("/e/welcome.html", "<html><body>\n---\n</body></html>")).toBe("html");
    // Front matter has to close.
    expect(formatOf("/e/welcome.html", "---\ntitle: Welcome\n<p>Hi</p>")).toBe("html");
  });

  test("a BOM and CRLF do not hide the front matter", () => {
    expect(formatOf("/e/a.html", "﻿---\r\ntitle: x\r\n---\r\n<p>Hi</p>")).toBe("maizzle");
  });
});

describe("resolving the workspace's compiler", () => {
  test("finds what the workspace installed", () => {
    expect(resolveCompiler(root, "mjml")).toContain("node_modules");
    expect(resolveCompiler(root, "maizzle")).toContain("@maizzle");
  });

  test("does not fall back to our own node_modules", () => {
    // The decisive case: this repo has @emailens/engine installed and the test
    // workspace does not, so a resolver anchored at the wrong place would
    // still find things. Neither compiler exists in `bare`.
    expect(resolveCompiler(bare, "mjml")).toBeUndefined();
    expect(resolveCompiler(bare, "maizzle")).toBeUndefined();
  });

  test("html needs no compiler", () => {
    expect(resolveCompiler(root, "html")).toBeUndefined();
  });
});

describe("compiling", () => {
  test("html passes through untouched", async () => {
    const result = await compileInWorkspace("<html><body>hi</body></html>", "html", bare);
    expect(result).toEqual({ ok: true, html: "<html><body>hi</body></html>" });
  });

  test("MJML becomes HTML the engine can analyse", async () => {
    const source = `<mjml><mj-body><mj-section><mj-column>
      <mj-text font-size="1rem">Hello</mj-text>
    </mj-column></mj-section></mj-body></mjml>`;
    const result = await compileInWorkspace(source, "mjml", root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.html).toContain("<table>");

    // The point of compiling: the finding is real and comes from the output.
    const warnings = auditEmail(result.html).compatibility.warnings;
    expect(warnings.some((w) => w.property === "font-size" && w.severity === "info")).toBe(true);
  });

  test("Maizzle is given the workspace as its cwd, so <extends> can resolve", async () => {
    // The one thing the extension must not do is what the engine's own Maizzle
    // compiler does — reject layouts and partials. They are how real projects
    // are written, and the file being compiled is the user's own.
    const result = await compileInWorkspace("---\na: 1\n---\n<p>__CWD__</p>", "maizzle", root);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.html).toContain(root);
    expect(result.html).not.toContain("---");
  });

  test("a compiler the workspace lacks is reported, with the command that fixes it", async () => {
    const result = await compileInWorkspace("<mjml></mjml>", "mjml", bare);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("missing");
    expect(result.message).toContain("mjml");
    expect(result.install).toBe(installHint("mjml"));
  });

  test("MJML reports bad markup by returning errors, not by throwing", async () => {
    const result = await compileInWorkspace("<mjml><mj-broken /></mjml>", "mjml", root);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("failed");
    expect(result.message).toContain("unknown tag mj-broken");
    // The line the compiler blamed is carried through, so the diagnostic can
    // land on it instead of on line 1.
    expect(result.line).toBe(3);
  });

  test("a compiler that never returns does not hang the editor", async () => {
    const started = Date.now();
    const result = await compileInWorkspace("<mjml><mj-hang /></mjml>", "mjml", root, 200);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("did not finish");
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  test("the editor waits ten seconds by default", () => {
    // Maizzle runs Tailwind and PostCSS, which is seconds on a real project.
    expect(COMPILE_TIMEOUT_MS).toBe(10_000);
  });
});

describe("placing a finding back in the source", () => {
  // Compiling loses the map from output to source. Rather than anchor
  // everything at line 1 and call it a position, a finding is placed only
  // where its declaration is unambiguous.

  test("an MJML attribute, when there is exactly one", () => {
    const source = `<mj-text font-size="1rem">Hi</mj-text>`;
    const at = locateInSource(source, "font-size", "1rem")!;
    expect(source.slice(at.offset, at.offset + at.length)).toBe('font-size="1rem"');
  });

  test("a CSS declaration, when there is exactly one", () => {
    const source = `<mj-style>.a { font-size: 1rem; }</mj-style>`;
    const at = locateInSource(source, "font-size", "1rem")!;
    expect(source.slice(at.offset, at.offset + at.length)).toBe("font-size: 1rem");
  });

  test("nothing, when the declaration appears twice", () => {
    // Two candidates means guessing which one the finding meant, and a wrong
    // underline reads as a fact. No position is the honest answer.
    const source = `<mj-text font-size="1rem">a</mj-text><mj-text font-size="1rem">b</mj-text>`;
    expect(locateInSource(source, "font-size", "1rem")).toBeUndefined();
  });

  test("nothing, when the property is absent from the source", () => {
    // The compiler generated it — `border-collapse` is in every MJML output
    // and in no MJML source.
    expect(locateInSource("<mjml><mj-body /></mjml>", "border-collapse")).toBeUndefined();
  });

  test("falls back to the property alone, still only when unique", () => {
    expect(locateInSource(`<mj-text font-size="14px">Hi</mj-text>`, "font-size")).toBeDefined();
    expect(
      locateInSource(`<mj-text font-size="14px">a</mj-text><p style="font-size:2px">b</p>`, "font-size"),
    ).toBeUndefined();
  });

  test("a property whose name is a regex is matched literally", () => {
    // Rule codes reach this function directly, and not all of them are CSS
    // property names.
    expect(() => locateInSource("<p>a+b</p>", "a+b")).not.toThrow();
    expect(locateInSource("<p>x</p>", "")).toBeUndefined();
  });
});
