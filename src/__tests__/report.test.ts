import { describe, expect, test } from "bun:test";
import { auditEmail } from "@emailens/engine";
import { toFindings, worstClient } from "../report";

/**
 * These run the real engine and assert on the source text at each finding's
 * position, not on the numbers — a range that is off by one still looks
 * plausible in a snapshot and wrong in the editor.
 */

const LINES = [
  /*  1 */ "<html>",
  /*  2 */ "<head>",
  /*  3 */ "  <style>",
  /*  4 */ "    .card { border-radius: 8px; }",
  /*  5 */ "  </style>",
  /*  6 */ "</head>",
  /*  7 */ "<body>",
  /*  8 */ '  <a href="http://example.com">read more</a>',
  /*  9 */ '  <div style="border-radius:4px">a</div>',
  /* 10 */ '  <div style="border-radius:4px">b</div>',
  /* 11 */ "  <p>Hello {{first_name}}</p>",
  /* 12 */ "</body>",
  /* 13 */ "</html>",
];
const HTML = LINES.join("\n");

function findings(html = HTML, options?: Parameters<typeof toFindings>[1]) {
  return toFindings(auditEmail(html, { positions: true }), options);
}

/** The source text a finding underlines. */
function underlined(finding: { loc?: { offset: number; length: number } }, html = HTML) {
  return finding.loc ? html.slice(finding.loc.offset, finding.loc.offset + finding.loc.length) : undefined;
}

describe("findings point at the source", () => {
  test("a link finding underlines the href", () => {
    const finding = findings().find((f) => f.code === "insecure-link");
    expect(underlined(finding!)).toBe('href="http://example.com"');
  });

  test("a CSS finding in a <style> block underlines the declaration", () => {
    const finding = findings().find((f) => f.code === "border-radius" && f.loc!.line === 4);
    expect(underlined(finding!)).toBe("border-radius: 8px");
  });

  test("a template variable underlines the variable", () => {
    const finding = findings().find((f) => f.code === "unresolved-variable");
    expect(underlined(finding!)).toBe("{{first_name}}");
  });
});

describe("one underline per element, not per client", () => {
  test("a property broken in several clients is a single finding naming them", () => {
    const inline = findings().filter((f) => f.code === "border-radius" && f.loc!.line === 9);
    expect(inline).toHaveLength(1);
    expect(inline[0].alsoInClients!.length).toBeGreaterThan(1);
    expect(inline[0].source).toMatch(/^\d+ clients$/);
    // Clients where the property is dropped and where it is merely partial are
    // one finding, at the worse of the two severities.
    expect(inline[0].message).toContain("not supported in");
    expect(inline[0].message).toContain("partial support in");
    expect(inline[0].severity).toBe("warning");
  });

  test("every element that breaks a rule gets its own underline", () => {
    // Two <div>s, same rule: the engine reports one warning carrying both
    // positions, and both must be underlined.
    const lines = findings()
      .filter((f) => f.code === "border-radius")
      .map((f) => f.loc!.line)
      .sort((a, b) => a - b);
    expect(lines).toEqual([4, 9, 10]);
  });

  test("occurrences are capped so one mistake can't fill the panel", () => {
    const many = `<body>${'<div style="border-radius:4px">x</div>'.repeat(50)}</body>`;
    const capped = toFindings(auditEmail(many, { positions: true }), {
      maxOccurrencesPerRule: 5,
    }).filter((f) => f.code === "border-radius");
    expect(capped).toHaveLength(5);
  });
});

describe("filtering and fallbacks", () => {
  test("clients can be narrowed", () => {
    const only = findings(HTML, { clients: ["gmail-web"] });
    const compat = only.filter((f) => f.alsoInClients || f.source.includes("-"));
    for (const finding of compat) {
      if (finding.alsoInClients) expect(finding.alsoInClients).toEqual(["gmail-web"]);
    }
    expect(only.length).toBeGreaterThan(0);
  });

  test("document-level findings are kept, without a position", () => {
    const documentLevel = findings().filter((f) => !f.loc);
    expect(documentLevel.length).toBeGreaterThan(0);
    // They are real findings, not placeholders.
    for (const finding of documentLevel) expect(finding.message.length).toBeGreaterThan(0);
  });

  test("a clean email produces no compatibility findings", () => {
    const clean = '<html lang="en"><head><meta charset="utf-8"><title>Hi</title></head><body><p>Hi</p></body></html>';
    const compat = toFindings(auditEmail(clean, { positions: true })).filter((f) => f.alsoInClients);
    expect(compat).toHaveLength(0);
  });
});

describe("status bar", () => {
  test("reports the client in the worst shape", () => {
    const report = auditEmail(HTML, { positions: true });
    const worst = worstClient(report.compatibility.scores)!;
    const scores = Object.values(report.compatibility.scores).map((s) => s.score);
    expect(worst.score).toBe(Math.min(...scores));
  });

  test("no clients means no status", () => {
    expect(worstClient({})).toBeUndefined();
  });
});
