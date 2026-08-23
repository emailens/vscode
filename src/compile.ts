/**
 * Compiling MJML and Maizzle sources before analysis.
 *
 * Free of the `vscode` module, so the interesting decisions — which format a
 * file is, whether the workspace can compile it, where a finding in the output
 * came from in the source — are testable without an editor.
 *
 * Three rules shape this file.
 *
 * **The compiler comes from the workspace, never from us.** MJML alone is
 * megabytes, and Maizzle pulls in Tailwind and PostCSS; bundling either would
 * dwarf the extension and still be the wrong version. A project's own compiler
 * is the one whose output actually gets sent, so that is the one we run. A
 * workspace without it is told so rather than silently skipped.
 *
 * **We do not use the engine's own compilers, deliberately.** They exist to
 * serve a hosted API, where the input is a stranger's, so they reject
 * `<extends>`, `<include>` and every other Maizzle directive that reads the
 * file system. That is right there and wrong here: the source is the user's
 * own file in their own workspace, layouts and partials are how real Maizzle
 * projects are written, and the editor already reads those files to show them.
 *
 * **A position is either earned or absent.** Compiling loses the mapping from
 * output back to source, and the engine has no source maps yet
 * (emailens/engine#7). Rather than anchor every finding at line 1 and call it
 * a position, a finding is placed only where its declaration occurs exactly
 * once in the source; everything else is reported against the file. An
 * underline on the wrong characters reads as a fact, and is worse than no
 * underline at all.
 */
import { createRequire } from "node:module";
import { extname, join } from "node:path";

/** The formats this extension can analyse. */
export type Format = "html" | "mjml" | "maizzle";

/** Formats that have to be compiled before the engine sees them. */
export const COMPILED_FORMATS: readonly Format[] = ["mjml", "maizzle"];

/** How long a compile may take before we stop waiting for it. */
export const COMPILE_TIMEOUT_MS = 10_000;

/** The npm package each format needs, and what to tell someone who lacks it. */
const COMPILERS: Record<Exclude<Format, "html">, { module: string; install: string }> = {
  mjml: { module: "mjml", install: "npm install --save-dev mjml" },
  maizzle: { module: "@maizzle/framework", install: "npm install --save-dev @maizzle/framework" },
};

/**
 * Maizzle templates are `.html` with YAML front matter, so the extension alone
 * cannot tell one from an ordinary email. The front matter can.
 */
const FRONT_MATTER = /^﻿?---\r?\n[\s\S]*?\r?\n---/;

/** What format is this file, by extension and then by content? */
export function formatOf(filePath: string, source: string): Format {
  if (extname(filePath).toLowerCase() === ".mjml") return "mjml";
  return FRONT_MATTER.test(source) ? "maizzle" : "html";
}

export interface CompileSuccess {
  ok: true;
  html: string;
}

export interface CompileFailure {
  ok: false;
  /** `missing` names a compiler the workspace lacks; `failed` is the compiler's own error. */
  reason: "missing" | "failed";
  message: string;
  /** For `missing`, the command that fixes it. */
  install?: string;
  /** The source line the compiler blamed, 1-based, when it named one. */
  line?: number;
}

export type CompileResult = CompileSuccess | CompileFailure;

/**
 * Resolve a format's compiler from `workspaceRoot`'s dependency tree.
 *
 * Returns the resolved module path, or undefined when the workspace does not
 * have it installed. Resolution is anchored at the workspace's `package.json`
 * rather than at this file, which is what keeps us out of our own
 * `node_modules`.
 */
export function resolveCompiler(workspaceRoot: string, format: Format): string | undefined {
  if (format === "html") return undefined;
  try {
    return createRequire(join(workspaceRoot, "package.json")).resolve(COMPILERS[format].module);
  } catch {
    return undefined;
  }
}

/** The install command for a format's compiler. */
export function installHint(format: Exclude<Format, "html">): string {
  return COMPILERS[format].install;
}

/**
 * Compile `source` to HTML using the workspace's own compiler.
 *
 * `html` passes straight through. Every other format loads its compiler from
 * `workspaceRoot`; a compiler that is absent, that throws, or that runs past
 * the timeout comes back as a failure to report rather than an exception to
 * swallow or a hang to wonder about.
 */
export async function compileInWorkspace(
  source: string,
  format: Format,
  workspaceRoot: string,
  timeoutMs: number = COMPILE_TIMEOUT_MS,
): Promise<CompileResult> {
  if (format === "html") return { ok: true, html: source };

  const resolved = resolveCompiler(workspaceRoot, format);
  if (!resolved) {
    return {
      ok: false,
      reason: "missing",
      message: `${COMPILERS[format].module} is not installed in this workspace, so this file cannot be compiled for analysis.`,
      install: COMPILERS[format].install,
    };
  }

  try {
    const html = await withTimeout(
      format === "mjml" ? runMjml(resolved, source) : runMaizzle(resolved, source, workspaceRoot),
      `${COMPILERS[format].module} did not finish within ${timeoutMs / 1000}s.`,
      timeoutMs,
    );
    return { ok: true, html };
  } catch (err) {
    return { ok: false, reason: "failed", ...describe(err) };
  }
}

function withTimeout<T>(work: Promise<T>, message: string, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** An unknown thrown value, as a message and the line it blamed if it named one. */
function describe(err: unknown): { message: string; line?: number } {
  const message = err instanceof Error ? err.message : String(err);
  const match = /\bline (\d+)/i.exec(message);
  return match ? { message, line: Number(match[1]) } : { message };
}

async function runMjml(resolved: string, source: string): Promise<string> {
  const mod = await import(resolved);
  const mjml2html = mod.default?.default ?? mod.default ?? mod;
  if (typeof mjml2html !== "function") throw new Error("mjml exposes no callable export.");
  const result = await mjml2html(source, { validationLevel: "soft" });
  // MJML reports malformed markup rather than throwing, and a template that
  // will not compile is a real problem that belongs in the Problems panel.
  if (result?.errors?.length) {
    const first = result.errors[0];
    throw new Error(first.formattedMessage ?? first.message ?? "MJML failed to compile.");
  }
  if (typeof result?.html !== "string") throw new Error("mjml returned no HTML.");
  return result.html;
}

async function runMaizzle(resolved: string, source: string, workspaceRoot: string): Promise<string> {
  const mod = await import(resolved);
  const render = mod.render ?? mod.default?.render;
  if (typeof render !== "function") throw new Error("@maizzle/framework exposes no render().");
  // `cwd` is what lets <extends> and <include> find the project's layouts and
  // partials — the whole reason for running the workspace's own compiler.
  const result = await render(source, { cwd: workspaceRoot, locals: {} });
  const html = typeof result === "string" ? result : result?.html;
  if (typeof html !== "string") throw new Error("@maizzle/framework returned no HTML.");
  return html;
}

/**
 * Where in the source a finding belongs, when that can be established beyond
 * doubt.
 *
 * The compiled HTML carries no map back, so this looks for the declaration in
 * the source text instead, in the two spellings a framework uses: a CSS
 * declaration (`font-size: 1rem`) and an MJML attribute (`font-size="1rem"`).
 * A position is returned only when exactly one occurrence exists — two matches
 * means guessing which one the finding meant.
 */
export function locateInSource(
  source: string,
  property: string,
  value?: string,
): { offset: number; length: number } | undefined {
  if (!property) return undefined;
  const prop = escapeRegExp(property);
  const patterns = value
    ? [
        new RegExp(`${prop}\\s*:\\s*${escapeRegExp(value)}`, "gi"),
        new RegExp(`${prop}\\s*=\\s*["']${escapeRegExp(value)}["']`, "gi"),
      ]
    : [new RegExp(`${prop}\\s*[:=]`, "gi")];

  for (const pattern of patterns) {
    const found = [...source.matchAll(pattern)];
    if (found.length === 1 && found[0].index !== undefined) {
      return { offset: found[0].index, length: found[0][0].length };
    }
    // More than one match is ambiguous, and any looser pattern after this one
    // can only be more ambiguous. Stop rather than widen.
    if (found.length > 1) return undefined;
  }
  return undefined;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
