/**
 * Project configuration.
 *
 * A team's choice of clients and skipped checks belongs in the repo, next to
 * the CI that enforces the same thing — not in each person's editor settings,
 * where it drifts. So `.emailensrc` (or an `emailens` key in `package.json`)
 * wins over user settings for the fields it sets, and user settings decide
 * everything it doesn't.
 *
 * Free of the `vscode` module: the merge and the parse are plain functions.
 */

/** The fields a project file may set. Deliberately the CLI's flags, no more. */
export interface ProjectConfig {
  clients?: string[];
  skip?: string[];
  include?: string[];
}

export interface EditorConfig {
  clients: string[];
  skip: string[];
  include: string[];
  [key: string]: unknown;
}

const FIELDS = ["clients", "skip", "include"] as const;

/**
 * Read a project config out of a `.emailensrc` or `package.json` body.
 *
 * Returns undefined for anything unusable — a malformed file is a reason to
 * fall back to settings, not to stop linting. The caller reports it.
 */
export function parseProjectConfig(
  source: string,
  from: "emailensrc" | "package.json",
): ProjectConfig | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") return undefined;

  const body = from === "package.json" ? (parsed as Record<string, unknown>).emailens : parsed;
  if (!body || typeof body !== "object") return undefined;

  const config: ProjectConfig = {};
  for (const field of FIELDS) {
    const value = (body as Record<string, unknown>)[field];
    if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
      config[field] = value as string[];
    }
  }
  return Object.keys(config).length ? config : undefined;
}

/** Project file over editor settings, field by field. */
export function mergeConfig(settings: EditorConfig, project?: ProjectConfig): EditorConfig {
  if (!project) return settings;
  const merged = { ...settings };
  for (const field of FIELDS) {
    const value = project[field];
    if (value) merged[field] = value;
  }
  return merged;
}

/** Which fields the project file is deciding, for the status bar tooltip. */
export function overriddenFields(project?: ProjectConfig): string[] {
  if (!project) return [];
  return FIELDS.filter((field) => project[field] !== undefined);
}
