import { describe, expect, it } from "vitest";
import type { BenchmarkSummary } from "@/lib/state";
import { buildBenchmarkGroups, l1Label, parseModelNomenclature } from "./benchmarkGroups";

const mk = (id: string, recipe: string | null, startedAt: string): BenchmarkSummary =>
  ({ id, recipe, startedAt }) as unknown as BenchmarkSummary;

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
  it("collapses runs to the recipe level under an L1 family, newest first", () => {
    const items = [
      mk("bench_a", "qwen3-max-fp8", "2026-12-01T00:00:00Z"),
      mk("bench_b", "qwen3-max-fp8", "2026-12-15T00:00:00Z"),
      mk("bench_c", "llama3.1-8b-instruct", "2026-12-10T00:00:00Z"),
    ];
    const groups = buildBenchmarkGroups(items);
    expect(groups.map((g) => g.key)).toEqual(["llama3.1-8b", "qwen3-max"]);

    const qwen = groups.find((g) => g.key === "qwen3-max");
    expect(qwen?.runCount).toBe(2);
    expect(qwen?.recipes.map((r) => r.label)).toEqual(["qwen3-max-fp8"]);
    // newest first
    expect(qwen?.recipes[0].runs.map((r) => r.item.id)).toEqual(["bench_b", "bench_a"]);
  });
});
