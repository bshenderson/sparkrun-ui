/**
 * GXTD-1093 — hierarchical benchmark presentation helpers.
 *
 * Parses a model/recipe name into its nomenclature (family, size, precision,
 * variant) and groups flat `BenchmarkSummary` runs into an L1 family[-size] /
 * L2 [-precision][-variant] tree that collapses to the recipe level by default.
 * Pure functions over existing data — no new wire schema; kept unit-testable in
 * the same style as lib/eval-collection.ts.
 */

export interface ParsedModel {
  raw: string;
  family?: string;
  size?: string;
  precision?: string;
  variant?: string;
}

const PRECISION_TOKENS = new Set([
  "nvfp4",
  "mxfp4",
  "fp8",
  "fp16",
  "bf16",
  "f16",
  "f32",
  "int4",
  "int8",
]);

function isPrecisionToken(token: string): boolean {
  const t = token.toLowerCase();
  return PRECISION_TOKENS.has(t) || /^q\d/.test(t);
}

function isSizeToken(token: string): boolean {
  const t = token.toLowerCase();
  return /^\d+(?:\.\d+)?b$/.test(t) || t === "max" || t === "plus";
}

/** Split a name into classified tokens, preserving order. */
export function parseModelNomenclature(rawName: string | null | undefined): ParsedModel {
  const raw = (rawName ?? "").trim();
  if (!raw) return { raw };

  const tokens = raw.split(/[-_/ ]+/).filter(Boolean);
  let familyEnd = -1; // index of the last token that belongs to the family
  for (let i = 0; i < tokens.length; i++) {
    if (isSizeToken(tokens[i]) || isPrecisionToken(tokens[i])) {
      familyEnd = i - 1;
      break;
    }
  }

  const out: ParsedModel = { raw };
  if (familyEnd >= 0) {
    out.family = tokens.slice(0, familyEnd + 1).join("-");
  } else {
    // No size/precision token found — the whole name is the family.
    out.family = tokens.join("-");
  }

  const rest = tokens.slice(familyEnd + 1 === -1 ? 0 : familyEnd + 1);
  for (const t of rest) {
    if (isSizeToken(t) && !out.size) out.size = t.toLowerCase();
    else if (isPrecisionToken(t) && !out.precision) out.precision = t.toLowerCase();
  }

  // variant: trailing non-family tokens that are neither size nor precision
  // (e.g. instruct / chat / tool / think).
  const tail = rest.filter((t) => !isSizeToken(t) && !isPrecisionToken(t));
  if (tail.length > 0) out.variant = tail.join("-");

  return out;
}

/** L1 label: family[-size]; falls back to the raw name when unparseable. */
export function l1Label(parsed: ParsedModel): string {
  const base = parsed.family ?? parsed.raw;
  if (!base) return "Unknown";
  return parsed.size ? `${base}-${parsed.size}` : base;
}

/** L2 label: [-precision][-variant]; empty when neither is present. */
export function l2Label(parsed: ParsedModel): string {
  const parts = [parsed.precision, parsed.variant].filter(Boolean);
  return parts.length > 0 ? `-${parts.join("-")}` : "";
}

/** A single benchmark run (from the flat list) plus its parsed nomenclature. */
export interface GroupedRun<T> {
  item: T;
  name: string;
  parsed: ParsedModel;
}

/** Distinct recipe/model node at the L2 level, with its runs over time. */
export interface RecipeGroup<T> {
  key: string;
  label: string;
  l2: string;
  runs: GroupedRun<T>[];
}

/** Top-level family[-size] group containing recipe nodes. */
export interface L1Group<T> {
  key: string;
  label: string;
  recipes: RecipeGroup<T>[];
  runCount: number;
}

function nameOf<T>(item: T): string {
  const anyItem = item as { recipe?: unknown; id?: unknown };
  return String(anyItem.recipe ?? anyItem.id ?? "").trim();
}

/**
 * Group flat benchmark runs into an L1/L2 tree. Collapsed to the recipe level
 * by default (each distinct model name is a node); `runs` are ordered newest
 * first so the aggregate-over-time view reads top-to-bottom as most-recent-first.
 */
export function buildBenchmarkGroups<T extends object>(items: T[]): L1Group<T>[] {
  const byRecipe = new Map<string, GroupedRun<T>[]>();
  for (const item of items) {
    const name = nameOf(item);
    if (!name) continue;
    const parsed = parseModelNomenclature(name);
    const list = byRecipe.get(name) ?? [];
    list.push({ item, name, parsed });
    byRecipe.set(name, list);
  }

  // Order runs newest-first within each recipe (by startedAt/updatedAt if present).
  const sortRuns = <R extends { item: object; }>(runs: R[]): void => {
    runs.sort((a, b) => {
      const ta = String((a.item as Record<string, unknown>).startedAt ?? "");
      const tb = String((b.item as Record<string, unknown>).startedAt ?? "");
      return tb.localeCompare(ta);
    });
  };

  const l1Map = new Map<string, L1Group<T>>();
  for (const [name, runs] of byRecipe) {
    sortRuns(runs);
    const parsed = runs[0].parsed;
    const l1Key = l1Label(parsed);
    const group = l1Map.get(l1Key) ?? { key: l1Key, label: l1Key, recipes: [], runCount: 0 };
    group.recipes.push({
      key: name,
      label: name,
      l2: l2Label(parsed),
      runs,
    });
    group.runCount += runs.length;
    l1Map.set(l1Key, group);
  }

  // Deterministic ordering: family alphabetically, recipes within a family too.
  const groups = [...l1Map.values()];
  for (const g of groups) g.recipes.sort((a, b) => a.label.localeCompare(b.label));
  return groups.sort((a, b) => a.key.localeCompare(b.key));
}
