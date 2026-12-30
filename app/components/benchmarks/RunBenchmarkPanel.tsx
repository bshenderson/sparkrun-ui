"use client";

import { useState } from "react";
import { Button } from "@/app/components/ui/Button";
import { SPARKDASH_MODES, buildPerformanceArgs, buildToolsArgs } from "@/lib/bench";

interface RunBenchmarkPanelProps {
  /** Optional recipe name suggestions (from the server) rendered as a datalist. */
  recipeNames?: string[];
}

/**
 * GXTD-1092 — "Run Benchmark" panel on the benchmarks page. Selects a recipe,
 * a benchmark type (performance = llama-benchy / tools = tool-eval-bench), an
 * optional SparkDash Simple/Regular/Hard mode preset, and the target surface,
 * then launches via the admin-only `/api/admin/sparky` run_benchmark action.
 */
export function RunBenchmarkPanel({ recipeNames }: RunBenchmarkPanelProps) {
  const [recipeName, setRecipeName] = useState("");
  const [benchmarkType, setBenchmarkType] = useState<"performance" | "tools">("tools");
  const [modeId, setModeId] = useState<string>("regular");
  const [baseArgsText, setBaseArgsText] = useState(SPARKDASH_MODES[1].baseArgs.join(", "));
  const [surface, setSurface] = useState<"tp1" | "tp2">("tp1");
  const [clusterName, setClusterName] = useState("");
  const [profile, setProfile] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const applyMode = (id: string) => {
    setModeId(id);
    const mode = SPARKDASH_MODES.find((m) => m.id === id);
    if (mode) setBaseArgsText(mode.baseArgs.join(", "));
  };

  const hosts = surface === "tp2" ? ["jabber1", "jabber2"] : ["jabber2"];
  const baseArgs = baseArgsText.split(",").map((s) => s.trim()).filter(Boolean);
  const preview = (benchmarkType === "performance" ? buildPerformanceArgs : buildToolsArgs)({
    recipeName: recipeName || "<recipe>",
    hosts,
    tp: surface === "tp2" ? 2 : 1,
    cluster: clusterName.trim() || null,
    profile: profile.trim() || null,
    baseArgs,
  });

  const run = async () => {
    if (!recipeName.trim()) {
      setResult({ ok: false, message: "Enter a recipe name to benchmark." });
      return;
    }
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch("/sparkrun/api/admin/sparky", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "run_benchmark",
          recipeName: recipeName.trim(),
          benchmarkType,
          hosts,
          tp: surface === "tp2" ? 2 : 1,
          cluster: clusterName.trim() || undefined,
          profile: profile.trim() || undefined,
          baseArgs,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
      if (res.ok && data.ok) {
        setResult({ ok: true, message: `Benchmark launched — ID ${data.id ?? "(unknown)"}. Track it under Recent jobs.` });
      } else {
        setResult({ ok: false, message: data.error ?? `Launch failed (${res.status}).` });
      }
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-6 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-1 text-sm font-medium text-zinc-700 dark:text-zinc-300">Run benchmark</div>
      <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
        Launch a llama-benchy (performance) or tool-eval-bench / SparkDash (tools) run against a recipe.
        Admin-only; the benchmark streams into Recent jobs and the results list below.
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-xs text-zinc-600 dark:text-zinc-400">
          Recipe name
          <input
            list="bench-recipe-names"
            value={recipeName}
            onChange={(e) => setRecipeName(e.target.value)}
            placeholder="e.g. qwen3-max-fp8"
            className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950"
          />
          {recipeNames && recipeNames.length > 0 && (
            <datalist id="bench-recipe-names">
              {recipeNames.map((n) => (
                <option key={n} value={n} />
              ))}
            </datalist>
          )}
        </label>

        <label className="text-xs text-zinc-600 dark:text-zinc-400">
          Benchmark type
          <select
            value={benchmarkType}
            onChange={(e) => setBenchmarkType(e.target.value as "performance" | "tools")}
            className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950"
          >
            <option value="tools">Tools (tool-eval-bench / SparkDash)</option>
            <option value="performance">Performance (llama-benchy)</option>
          </select>
        </label>

        <label className="text-xs text-zinc-600 dark:text-zinc-400">
          Target surface
          <select
            value={surface}
            onChange={(e) => setSurface(e.target.value as "tp1" | "tp2")}
            className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950"
          >
            <option value="tp1">TP1 — jabber2</option>
            <option value="tp2">TP2 — jabber1 + jabber2</option>
          </select>
        </label>

        <label className="text-xs text-zinc-600 dark:text-zinc-400">
          Profile (optional)
          <input
            value={profile}
            onChange={(e) => setProfile(e.target.value)}
            placeholder="registered profile name or path"
            className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950"
          />
        </label>
      </div>

      {benchmarkType === "tools" && (
        <div className="mt-3">
          <div className="mb-1 text-xs text-zinc-600 dark:text-zinc-400">SparkDash mode</div>
          <div className="flex flex-wrap gap-2">
            {SPARKDASH_MODES.map((m) => (
              <Button
                key={m.id}
                size="sm"
                variant={modeId === m.id ? "primary" : "secondary"}
                onClick={() => applyMode(m.id)}
              >
                {m.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      <label className="mt-3 block text-xs text-zinc-600 dark:text-zinc-400">
        Overrides ({benchmarkType === "tools" ? "SparkDash arena params" : "extra args"} as key=value, comma-separated)
        <textarea
          value={baseArgsText}
          onChange={(e) => setBaseArgsText(e.target.value)}
          rows={2}
          className="mt-1 w-full rounded-md border border-zinc-200 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950"
        />
      </label>

      <div className="mt-3 flex items-center gap-3">
        <Button variant="primary" onClick={run} disabled={busy}>
          {busy ? "Launching…" : "Run benchmark"}
        </Button>
        {result && (
          <span className={`text-xs ${result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
            {result.message}
          </span>
        )}
      </div>

      <pre className="mt-3 overflow-x-auto rounded-md bg-zinc-100 p-2 text-[11px] leading-snug text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400">
        {`sparkrun ${preview.join(" ")}`}
      </pre>
    </section>
  );
}
