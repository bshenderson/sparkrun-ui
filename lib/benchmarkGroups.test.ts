import { describe, expect, it } from "vitest";
import type { BenchmarkSummary } from "@/lib/state";
import { buildBenchmarkGroups, l1Label, parseModelNomenclature } from "./benchmarkGroups";

const mk = (id: string, recipe: string | null, startedAt: string): BenchmarkSummary =>
  ({ id, recipe, startedAt }) as unknown as BenchmarkSummary;

/** A summary carrying framework + status so the date+tool buckets are exercised. */
const mkFull = (
  id: string,
  recipe: string,
  framework: string | null,
  status: "completed" | "failed",
  startedAt: string,
): BenchmarkSummary =>
  ({ id, recipe, framework, status, startedAt }) as unknown as BenchmarkSummary;

describe("parseModelNomenclature", () => {
  it("splits family/size/precision for dash names", () => {
    const p = parseModelNomenclature("qwen3-max-fp8");
    expect(p.family).toBe("qwen3");
    expect(p.size).toBe("max");
    expect(p.precision).toBe("fp8");
  });

  it("preserves dotted versions and extracts size + variant", () => {
    const p = parseModelNomenclature("llama3.1-8b-instruct");
    expect(p.family).toBe("llama3.1");
    expect(p.size).toBe("8b");
    expect(p.variant).toBe("instruct");
  });

  it("groups a quantized family with no variant", () => {
    const p = parseModelNomenclature("gpt-oss-20b");
    expect(p.family).toBe("gpt-oss");
    expect(p.size).toBe("20b");
    expect(l1Label(p)).toBe("gpt-oss-20b");
  });

  it("falls back to the raw name when unparseable", () => {
    const p = parseModelNomenclature("mystery-model");
    expect(p.family).toBe("mystery-model");
    expect(l1Label(p)).toBe("mystery-model");
  });
});

describe("buildBenchmarkGroups", () => {
  it("groups by model, then by run date + tool, newest first", () => {
    const items = [
      mkFull("bench_a", "qwen3-max-fp8", "llama-benchy", "completed", "2026-12-01T10:00:00Z"),
      mkFull("bench_b", "qwen3-max-fp8", "tool-eval-bench", "completed", "2026-12-15T10:00:00Z"),
      mkFull("bench_c", "llama3.1-8b-instruct", "llama-benchy", "failed", "2026-12-10T10:00:00Z"),
    ];
    const groups = buildBenchmarkGroups(items);

    // Models sorted by label; two distinct recipes here.
    expect(groups.map((g) => g.key)).toEqual(["llama3.1-8b-instruct", "qwen3-max-fp8"]);

    const qwen = groups.find((g) => g.key === "qwen3-max-fp8");
    expect(qwen?.runCount).toBe(2);
    // Two date+tool buckets (dates differ), newest first; framework mapped to its label.
    expect(qwen?.groups.map((g) => `${g.dateLabel}:${g.toolLabel}`)).toEqual([
      "2026-12-15:tool-eval-bench",
      "2026-12-01:llama-bench", // llama-benchy -> llama-bench
    ]);
    expect(qwen?.groups[0].runs.map((r) => r.item.id)).toEqual(["bench_b"]);
    expect(qwen?.groups[0].runCount).toBe(1);
    expect(qwen?.groups[0].okCount).toBe(1);

    const llama = groups.find((g) => g.key === "llama3.1-8b-instruct");
    expect(llama?.runCount).toBe(1);
    expect(llama?.groups[0].toolLabel).toBe("llama-bench");
    expect(llama?.groups[0].okCount).toBe(0); // failed, not ok
  });

  it("buckets runs that share a date + tool together", () => {
    const items = [
      mkFull("bench_a", "same-model", "llama-benchy", "completed", "2026-12-01T08:00:00Z"),
      mkFull("bench_b", "same-model", "llama-benchy", "failed", "2026-12-01T09:00:00Z"),
    ];
    const groups = buildBenchmarkGroups(items);
    expect(groups).toHaveLength(1);
    expect(groups[0].groups).toHaveLength(1); // one date+tool bucket
    expect(groups[0].groups[0].runCount).toBe(2);
    expect(groups[0].groups[0].okCount).toBe(1);
    // newest first within the shared bucket
    expect(groups[0].groups[0].runs.map((r) => r.item.id)).toEqual(["bench_b", "bench_a"]);
  });

  it("keeps unnamed benchmarks grouped by their id with an unknown tool", () => {
    const items = [
      mk("bench_zzz", null, "2026-11-30T00:00:00Z"),
      mk("bench_yyy", null, ""),
    ];
    const groups = buildBenchmarkGroups(items);
    expect(groups.map((g) => g.key)).toEqual(["bench_yyy", "bench_zzz"]);
    // both unnamed runs share the unknown tool; dated one sorts before undated.
    const zzz = groups.find((g) => g.key === "bench_zzz");
    expect(zzz?.groups[0].toolLabel).toBe("unknown");
  });
});
