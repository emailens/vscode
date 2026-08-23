/**
 * Hovers: what happens to this property in every client.
 *
 * Free of the `vscode` module — finding the property under the cursor is string
 * work, and the support table is data, so both are tested directly.
 *
 * A diagnostic tells you a property is broken somewhere. A hover answers the
 * question that follows: broken *where*, and is it worth avoiding — which is
 * the caniemail lookup an email developer would otherwise go and do by hand.
 */
import { CSS_SUPPORT, EMAIL_CLIENTS } from "@emailens/engine";

const CLIENT_NAMES = new Map(EMAIL_CLIENTS.map((c) => [c.id, c.name]));

/** Longest CSS property name we will look backwards for. */
const MAX_PROPERTY_LENGTH = 40;

/**
 * The CSS property the offset sits inside, if any.
 *
 * Looks for `name:` around the cursor and accepts it only when the name is one
 * the engine tracks, which keeps prose and HTML attributes from being mistaken
 * for declarations.
 */
export function propertyAt(text: string, offset: number): string | undefined {
  if (offset < 0 || offset > text.length) return undefined;

  // Walk out to the edges of the token the cursor is in.
  let start = offset;
  while (start > 0 && isPropertyChar(text[start - 1])) start--;
  let end = offset;
  while (end < text.length && isPropertyChar(text[end])) end++;
  if (end === start) return undefined;
  if (end - start > MAX_PROPERTY_LENGTH) return undefined;

  const token = text.slice(start, end).toLowerCase();
  if (!CSS_SUPPORT[token]) return undefined;

  // A property is followed by a colon. Without that, `color` in `<p>color</p>`
  // would hover as CSS.
  const after = text.slice(end, end + 8);
  if (!/^\s*:/.test(after)) return undefined;

  return token;
}

function isPropertyChar(char: string): boolean {
  return /[a-zA-Z-]/.test(char);
}

/** Where a property breaks, as Markdown, or undefined if it breaks nowhere. */
export function supportMarkdown(property: string): string | undefined {
  const support = CSS_SUPPORT[property];
  if (!support) return undefined;

  const unsupported: string[] = [];
  const partial: string[] = [];
  let supported = 0;

  for (const client of EMAIL_CLIENTS) {
    switch (support[client.id]) {
      case "unsupported":
        unsupported.push(CLIENT_NAMES.get(client.id) ?? client.id);
        break;
      case "partial":
        partial.push(CLIENT_NAMES.get(client.id) ?? client.id);
        break;
      case "supported":
        supported++;
        break;
    }
  }

  const tracked = unsupported.length + partial.length + supported;
  if (tracked === 0) return undefined;

  const lines = [`**\`${property}\`** — supported in ${supported} of ${tracked} clients`];

  if (unsupported.length) {
    lines.push("", `**Dropped in:** ${unsupported.join(", ")}`);
  }
  if (partial.length) {
    lines.push("", `**Partial in:** ${partial.join(", ")}`);
  }
  if (!unsupported.length && !partial.length) {
    lines.push("", "Renders everywhere we track. One of the few.");
  }

  return lines.join("\n");
}
