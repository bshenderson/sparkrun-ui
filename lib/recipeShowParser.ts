/**
 * Parse the human-formatted summary emitted by `sparkrun recipe show` into a
 * normalized structure. The CLI prints capitalized "Label: value" header lines
 * followed by indented blocks (`Defaults:` / `Environment:` / `Command:`) and an
 * optional `VRAM Estimation:` section. This text is NOT valid YAML — recipe
 * names start with the reserved `@` indicator, so `yaml.parse()` throws on it —
 * which means we must parse the layout directly rather than round-tripping a
 * document. Returns null when the input isn't recognizable as a summary (e.g. a
 * raw YAML file read straight from disk), so callers can fall back to other
 * parsing strategies.
 */

export type RecipeShow = {
  /** Lowercased header label -> value, e.g. `name`, `model`, `container`. */
  fields: Record<string, string>;
  /** `Defaults:` block key -> value (e.g. `max_model_len`, `tensor_parallel`). */
  defaults: Record<string, string>;
  /** `Environment:` block KEY -> VALUE. */
  env: Record<string, string>;
  /** `Command:` block text (continuation backslashes stripped). */
  command?: string;
  /** `VRAM Estimation:` section label -> value. */
  vram: Record<string, string>;
};

type Block = "defaults" | "environment" | "command" | "vram";

const SECTION_STARTERS: Record<string, Block> = {
  defaults: "defaults",
  environment: "environment",
  command: "command",
  "vram estimation": "vram",
};

/** Strip a trailing shell line-continuation backslash and padding from one line. */
function stripContinuation(line: string): string {
  return line.replace(/[ \t]*\\[ \t]*$/, "").replace(/[ \t]+$/, "");
}

export function parseRecipeShow(text: string): RecipeShow | null {
  const fields: Record<string, string> = {};
  const defaults: Record<string, string> = {};
  const env: Record<string, string> = {};
  const vram: Record<string, string> = {};
  let commandLines: string[] | undefined;

  let block: Block | null = null;
  // Most recent top-level scalar field (lowercased); a following bare prose line
  // at column 0 is treated as a continuation of its value (multi-line
  // descriptions). Cleared on blank lines and section headers.
  let lastField: string | null = null;

  for (const raw of text.split(/\r?\n/)) {
    if (/^\s/.test(raw)) {
      const line = raw.trim();
      if (!line) continue;
      if (block === "command") {
        const cleaned = stripContinuation(line);
        if (cleaned) commandLines = [...(commandLines ?? []), cleaned];
        continue;
      }
      if (block === "environment") {
        const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
        if (m) env[m[1]] = m[2].trim();
        continue;
      }
      // indented "key: value" pairs. Defaults use snake_case keys; VRAM labels may be
      // human phrasing with spaces/hyphens ("Model weights", "Per-GPU total").
      if (block === "vram") {
        const m = line.match(/^([A-Za-z][A-Za-z0-9 _/-]*):\s?(.*)$/);
        if (m) vram[m[1]] = m[2].trim();
      } else if (block === "defaults") {
        const m = line.match(/^([A-Za-z_]\w*):\s?(.*)$/);
        if (m) defaults[m[1]] = m[2].trim();
      }
      continue;
    }

    // Blank line ends any active block.
    if (!raw.trim()) {
      block = null;
      commandLines = undefined;
      lastField = null;
      continue;
    }

    // Top-level "Label: value" scalar field or a section header.
    const m = raw.match(/^([A-Za-z][A-Za-z ]{1,40}):\s?(.*)$/);
    if (m) {
      const label = m[1].trim();
      const lower = label.toLowerCase();
      const inline = m[2].trim();

      const section = SECTION_STARTERS[lower];
      if (section) {
        block = section;
        commandLines = section === "command" ? [] : undefined;
        lastField = null;
        continue;
      }

      // First occurrence wins; a later repeat only fills in an empty value.
      if (!(lower in fields)) fields[lower] = inline;
      else if (inline && !fields[lower]) fields[lower] = inline;

      block = null;
      lastField = lower;
      continue;
    }

    // Non-blank, non-label top-level line: continuation of the previous field.
    const prose = raw.trim();
    if (lastField && prose) {
      fields[lastField] = [fields[lastField], prose].filter(Boolean).join(" ");
    }
  }

  // Recognize only when identity plus at least one concrete field is present, so
  // arbitrary text (raw YAML, error output) still falls through to the caller.
  if (!fields.name || !(fields.model || fields.container || fields.runtime)) return null;

  return {
    fields,
    defaults,
    env,
    command: commandLines?.length ? commandLines.join("\n") : undefined,
    vram,
  };
}

/** Registry prefix of a `@registry/name` recipe id (e.g. "homelab"), else null. */
export function registryPrefix(name: string): string | null {
  return name.startsWith("@") ? name.slice(1).split("/")[0] : null;
}
