import { describe, expect, test } from "bun:test";
import { createSession, EMAIL_CLIENTS } from "@emailens/engine";
import {
  clientOptions,
  contentSecurityPolicy,
  escapeAttribute,
  previewHtml,
  scoreChips,
  type PreviewData,
} from "../preview/content";

/**
 * The preview renders HTML someone else wrote, often carrying a tracking pixel
 * and sometimes carrying a script. Most of what is tested here is containment:
 * that the email cannot run code, cannot phone home unless asked, and cannot
 * break out of the attribute it is written into.
 */

const NONCE = "abcdef0123456789abcdef0123456789";

function data(overrides: Partial<PreviewData> = {}): PreviewData {
  return {
    clientId: "gmail-web",
    darkMode: false,
    loadRemoteImages: false,
    html: "<p>hello</p>",
    scores: { "gmail-web": { score: 90, errors: 0, warnings: 1, info: 0 } },
    warningCount: 1,
    ...overrides,
  };
}

describe("the email is contained", () => {
  test("it renders in a sandbox with neither scripts nor same-origin", () => {
    const page = previewHtml(NONCE, data());
    const iframe = page.match(/<iframe[^>]*>/)![0];
    // A bare `sandbox` is the most restrictive form: every capability off.
    expect(iframe).toContain(" sandbox ");
    expect(iframe).not.toContain("allow-scripts");
    expect(iframe).not.toContain("allow-same-origin");
    expect(iframe).toContain('referrerpolicy="no-referrer"');
  });

  test("a script in the email cannot escape the srcdoc attribute", () => {
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const page = previewHtml(NONCE, data({ html: hostile }));
    // Everything is inside the attribute — no raw <script> reaches the page.
    expect(page).not.toContain("<script>alert(2)</script>");
    expect(page).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
  });

  test("an email containing a quote cannot close the attribute", () => {
    const page = previewHtml(NONCE, data({ html: '<div title="x">"</div>' }));
    const iframe = page.match(/<iframe[\s\S]*?>/)![0];
    const srcdoc = iframe.match(/srcdoc="([\s\S]*?)"/)![1];
    expect(srcdoc).not.toContain('"');
    expect(srcdoc).toContain("&quot;");
  });

  test("only our own script may run, and only with the nonce", () => {
    const page = previewHtml(NONCE, data());
    expect(page).toContain(`script-src 'nonce-${NONCE}'`);
    expect(page).toContain(`<script nonce="${NONCE}">`);
  });
});

describe("remote images are a decision, not a default", () => {
  test("off, the policy allows no network image at all", () => {
    const csp = contentSecurityPolicy(NONCE, false);
    expect(csp).toContain("img-src data:");
    expect(csp).not.toContain("https:");
  });

  test("on, remote images are allowed", () => {
    expect(contentSecurityPolicy(NONCE, true)).toContain("img-src https: http: data:");
  });

  test("nothing else may reach the network in either case", () => {
    for (const remote of [true, false]) {
      const csp = contentSecurityPolicy(NONCE, remote);
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("font-src data:");
    }
  });
});

describe("the chrome", () => {
  test("every client is offered, grouped, with the current one selected", () => {
    const options = clientOptions("outlook-windows");
    for (const client of EMAIL_CLIENTS) expect(options).toContain(`value="${client.id}"`);
    expect(options).toContain('<optgroup label="Webmail">');
    expect(options).toContain('<optgroup label="Desktop">');
    expect(options).toContain('<optgroup label="Mobile">');
    expect(options).toContain('value="outlook-windows" selected');
  });

  test("score chips lead with the worst client", () => {
    const chips = scoreChips(
      {
        "gmail-web": { score: 95, errors: 0, warnings: 1, info: 0 },
        "outlook-windows": { score: 40, errors: 3, warnings: 2, info: 0 },
        "apple-mail-macos": { score: 70, errors: 0, warnings: 5, info: 0 },
      },
      "gmail-web",
    );
    const order = [...chips.matchAll(/data-client="([^"]+)"/g)].map((m) => m[1]);
    expect(order).toEqual(["outlook-windows", "apple-mail-macos", "gmail-web"]);
    expect(chips).toContain("poor");
    expect(chips).toContain("selected");
  });

  test("the dark-mode toggle is disabled for a client that has none", () => {
    const page = previewHtml(NONCE, data({ darkModeUnsupported: true }));
    expect(page).toMatch(/<button id="dark"[^>]*disabled/);
    expect(page).toContain("This client has no dark mode");
  });
});

describe("what the preview shows", () => {
  const HTML = `<html><head><style>.a { border-radius: 8px; }</style></head>
<body><div class="a" style="box-shadow: 0 0 2px #000">hi</div></body></html>`;

  test("the transform differs per client, which is the whole point", () => {
    const session = createSession(HTML);
    const gmail = session.transformForClient("gmail-web").html;
    const outlook = session.transformForClient("outlook-windows-legacy").html;
    expect(gmail).not.toBe(outlook);
  });

  test("dark mode changes the render for a client that supports it", () => {
    const session = createSession(HTML);
    const light = session.transformForClient("apple-mail-macos").html;
    const dark = session.simulateDarkMode("apple-mail-macos").html;
    expect(dark).not.toBe(light);
  });

  test("the escaped email survives the round trip unchanged", () => {
    // What the reader sees must be the transform, character for character.
    const transformed = createSession(HTML).transformForClient("gmail-web").html;
    const page = previewHtml(NONCE, data({ html: transformed }));
    // Escaping guarantees no bare quote inside, so the first one ends it.
    const srcdoc = page.match(/srcdoc="([^"]*)"/)![1];
    const unescaped = srcdoc
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
    expect(unescaped).toBe(transformed);
  });
});

describe("escaping", () => {
  test("ampersands are escaped first, so entities are not double-decoded", () => {
    expect(escapeAttribute('&amp; "x"')).toBe("&amp;amp; &quot;x&quot;");
  });
});
