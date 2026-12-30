/**
 * Benchmark presentation grouping.
 *
 * Groups flat `BenchmarkSummary` runs into a model → (date + tool) → runs tree:
 *   L1  model / recipe name
 *   L2  run date + benchmark framework (tool), with an "N runs - M ok" summary
 *   L3  individual benchmarks, newest first, each linking to its detail page
 *
 * Pure functions over the existing wire data — no new schema; kept unit-testable
 * in the same style as lib/eval-collection.ts. The model-nomenclature parser is
 * retained for parity with earlier groupings (and its own tests).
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

// ---------------------------------------------------------------------------
// Model → (date + tool) → runs grouping used by the benchmarks page.
// ---------------------------------------------------------------------------

/** A single benchmark run in a group. */
export interface GroupedRun<T> {
  item: T;
}

/** A date + framework (tool) bucket within a model, holding its runs. */
export interface DateToolGroup<T> {
  key: string; // `${date}|${tool}`
  dateLabel: string; // "2026-12-15" or "" when the run has no start time
  toolLabel: string; // display name for the benchmark framework (the "tool")
  runCount: number;
  okCount: number;
  runs: GroupedRun<T>[]; // newest first
}

/** Top-level model/recipe group containing its date+tool buckets. */
export interface ModelGroup<T> {
  key: string; // stable recipe identity (or the benchmark id when unnamed)
  label: string; // cleaned display name for the header
  groups: DateToolGroup<T>[]; // newest first
  runCount: number;
}

function asRecord(item: object): Record<string, unknown> {
  return item as Record<string, unknown>;
}

/** Stable grouping key: the recipe name, falling back to the benchmark id. */
export function recipeKeyOf<T>(item: T): string {
  const anyItem = item as { recipe?: unknown; id?: unknown };
  const raw = String(anyItem.recipe ?? anyItem.id ?? "").trim();
  return raw;
}

/** Clean a recipe name for display: drop the leading `@` and file extension. */
export function cleanRecipeLabel(name: string): string {
  let label = name.replace(/^@/, "");
  // Strip a trailing recipe filename so path-style recipes read as their dir.
  if (label.endsWith("/recipe.yaml") || label.endsWith("/recipe.yml")) {
    label = label.slice(0, -"/recipe.yaml".length);
  } else {
    label = label.replace(/\.ya?ml$/, "");
  }
  return label.trim() || name;
}

/** Map a benchmark framework to the human "tool" label shown in the header. */
export function toolDisplay(framework: string | null | undefined): string {
  if (!framework) return "unknown";
  switch (framework) {
    case "llama-benchy":
      return "llama-bench";
    default:
      return framework;
  }
}

function dateOf<T extends object>(item: T): string {
  const startedAt = String(asRecord(item).startedAt ?? "");
  return startedAt.slice(0, 10); // "" when absent
}

/** Newest-first ordering for a bucket's runs (by startedAt; empty dates last). */
function sortRunsNewestFirst<T extends object>(runs: GroupedRun<T>[]): void {
  runs.sort((a, b) => {
    const ta = String(asRecord(a.item).startedAt ?? "");
    const tb = String(asRecord(b.item).startedAt ?? "");
    return tb.localeCompare(ta);
  });
}

/** Newest-first ordering for date+tool buckets (by their latest run; empty last). */
function sortBucketsNewestFirst<T extends object>(groups: DateToolGroup<T>[]): void {
  const newest = (g: DateToolGroup<T>): string =>
    g.runs.reduce((m, r) => {
      const t = String(asRecord(r.item).startedAt ?? "");
      return t > m ? t : m;
    }, "");
  groups.sort((a, b) => newest(b).localeCompare(newest(a)));
}

/**
 * Group flat benchmark runs into a model → (date + tool) → runs tree. Each
 * distinct recipe is a top-level node; within it, runs are bucketed by their
 * start date and framework so the "tool + date" grouping reads at a glance.
 */
export function buildBenchmarkGroups<T extends object>(items: T[]): ModelGroup<T>[] {
  const byModel = new Map<string, GroupedRun<T>[]>();
  for (const item of items) {
    const key = recipeKeyOf(item);
    if (!key) continue;
    const list = byModel.get(key) ?? [];
    list.push({ item });
    byModel.set(key, list);
  }

  const models: ModelGroup<T>[] = [];
  for (const [key, runs] of byModel) {
    const buckets = new Map<string, DateToolGroup<T>>();
    for (const run of runs) {
      const record = asRecord(run.item);
      const dateLabel = dateOf(run.item);
      const framework = typeof record.framework === "string" ? record.framework : null;
      const toolLabel = toolDisplay(framework);
      const bucketKey = `${dateLabel}|${toolLabel}`;

      let bucket = buckets.get(bucketKey);
      if (!bucket) {
        bucket = { key: bucketKey, dateLabel, toolLabel, runCount: 0, okCount: 0, runs: [] };
        buckets.set(bucketKey, bucket);
      }
      bucket.runs.push(run);
      bucket.runCount += 1;
      if (record.status === "completed") bucket.okCount += 1;
    }

    const groups = [...buckets.values()];
    for (const g of groups) sortRunsNewestFirst(g.runs);
    sortBucketsNewestFirst(groups);

    models.push({ key, label: cleanRecipeLabel(key), groups, runCount: runs.length });
  }

  return models.sort((a, b) => a.label.localeCompare(b.label));
}
