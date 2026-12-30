"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Card, CardBody, CardHeader, CardTitle } from "@/app/components/ui/Card";
import { Badge } from "@/app/components/ui/Badge";
import { LocalTime } from "@/app/components/ui/LocalTime";
import { BenchmarkCharts } from "@/app/components/benchmarks/BenchmarkCharts";
import { rpc } from "@/lib/rpc/client";
import type { BenchmarkState, Consolidated } from "@/lib/state";

type Status = "running" | "completed" | "partial" | "failed" | "unknown";

function deriveStatus(state: BenchmarkState | null): Status {
  if (!state) return "unknown";
  const last = state.sessions?.[state.sessions.length - 1];
  if (!last) return "unknown";
  if (last.status === "completed") return "completed";
  if (last.status === "running") return "running";
  if (last.status === "partial") {
    if (!last.ended_at) return "running";
    return state.failed_indices?.length ? "failed" : "partial";
  }
  if (last.status === "failed") return "failed";
  if (!last.ended_at) return "running";
  return "unknown";
}

function statusTone(s: Status): "green" | "amber" | "red" | "sky" {
  switch (s) {
    case "completed":
      return "green";
    case "running":
      return "sky";
    case "failed":
      return "red";
    case "partial":
    case "unknown":
    default:
      return "amber";
  }
}

export function BenchmarkDetail({
  id,
  initialState,
  initialConsolidated,
}: {
  id: string;
  initialState: BenchmarkState | null;
  initialConsolidated: Consolidated | null;
}) {
  const [state, setState] = useState<BenchmarkState | null>(initialState);
  const [consolidated, setConsolidated] = useState<Consolidated | null>(initialConsolidated);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [streamDone, setStreamDone] = useState(false);
  const [logOpen, setLogOpen] = useState(true);
  const logBottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ac = new AbortController();
    let cancelled = false;

    (async () => {
      try {
        const iter = await rpc.benchmarks.watch({ id }, { signal: ac.signal });
        for await (const ev of iter) {
          if (cancelled) break;
          if (ev.type === "log") {
            setLogLines((prev) => {
              const next = [...prev, ev.line];
              return next.length > 1000 ? next.slice(-1000) : next;
            });
          } else if (ev.type === "state") {
            setState(ev.state as BenchmarkState);
          } else if (ev.type === "metrics") {
            setConsolidated((ev.consolidated as Consolidated | null) ?? null);
          } else if (ev.type === "done") {
            setStreamDone(true);
            break;
          } else if (ev.type === "error") {
            setStreamDone(true);
            break;
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    })();

    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [id]);

  useEffect(() => {
    if (logOpen) {
      logBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [logLines, logOpen]);

  const status = deriveStatus(state);
  const isLive = !streamDone && status === "running";

  const total = state?.schedule?.length ?? 0;
  const completed = state?.completed_indices?.length ?? 0;
  const failed = state?.failed_indices?.length ?? 0;
  const finished = completed + failed;
  const pct = total > 0 ? Math.min(100, Math.round((finished / total) * 100)) : 0;

  const baseArgs = useMemo(() => Object.entries(state?.base_args ?? {}), [state?.base_args]);

  // tool-eval-bench runs carry a different consolidated schema (final_score /
  // rating / deployability) than llama-benchy's per-run benchmark metrics.
  const isToolEval =
    state?.framework === "tool-eval-bench" ||
    (consolidated != null &&
      !Array.isArray((consolidated as unknown as Record<string, any>).benchmarks) &&
      typeof (consolidated as unknown as Record<string, any>).final_score !== "undefined");

  if (!state) {
    return (
      <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400">
        <Loader2 size={14} className="animate-spin" />
        Loading benchmark…
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-baseline justify-between">
        <div>
          <h1 className="font-mono text-lg font-semibold">{state.benchmark_id}</h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {state.recipe_qualified_name}
          </p>
        </div>
        <div className="flex gap-2">
          {state.framework && <Badge tone="sky">{state.framework}</Badge>}
          <Badge tone={statusTone(status)}>
            {isLive && <Loader2 size={10} className="mr-1 animate-spin" />}
            {status}
          </Badge>
        </div>
      </div>

      {isLive && total > 0 && (
        <Card>
          <CardBody className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between text-sm">
              <span className="font-medium">Progress</span>
              <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
                {finished} / {total}
                {failed > 0 && <span className="text-red-500"> ({failed} failed)</span>}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
              <div
                className="h-full bg-sky-500 transition-all dark:bg-sky-400"
                style={{ width: `${pct}%` }}
              />
            </div>
          </CardBody>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Run info</CardTitle>
          </CardHeader>
          <CardBody className="flex flex-col gap-2 text-sm">
            <Row label="Cluster" value={state.cluster_id ?? "—"} mono />
            <Row label="Started" value={<LocalTime iso={state.created_at} />} />
            <Row label="Updated" value={<LocalTime iso={state.updated_at} />} />
            <Row label="Sessions" value={String(state.session_count ?? 0)} />
            <Row
              label="Schedule"
              value={`${completed}/${total} completed${failed ? `, ${failed} failed` : ""}`}
            />
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Base args</CardTitle>
          </CardHeader>
          <CardBody className="flex flex-col gap-1 text-sm">
            {baseArgs.length === 0 && <span className="text-zinc-500 dark:text-zinc-400">—</span>}
            {baseArgs.map(([k, v]) => (
              <Row key={k} label={k} value={JSON.stringify(v)} mono />
            ))}
          </CardBody>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Sessions</CardTitle>
          </CardHeader>
          <CardBody className="flex flex-col gap-2 text-sm">
            {state.sessions?.length ? (
              state.sessions.map((s) => (
                <div
                  key={s.session}
                  className="flex flex-col gap-0.5 rounded-md border border-zinc-200 px-2 py-1.5 dark:border-zinc-800"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs">#{s.session}</span>
                    <Badge tone={s.status === "completed" ? "green" : "amber"}>{s.status}</Badge>
                  </div>
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">
                    <LocalTime iso={s.started_at} /> → <LocalTime iso={s.ended_at} />
                  </span>
                </div>
              ))
            ) : (
              <span className="text-zinc-500 dark:text-zinc-400">—</span>
            )}
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{isToolEval ? "Tool Eval Bench results" : "Throughput & latency"}</CardTitle>
        </CardHeader>
        <CardBody>
          {isToolEval && consolidated ? (
            <ToolEvalResults c={consolidated as unknown as Record<string, any>} />
          ) : consolidated && Array.isArray(consolidated.benchmarks) && consolidated.benchmarks.length > 0 ? (
            <BenchmarkCharts consolidated={consolidated} />
          ) : (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              No consolidated metrics yet.{" "}
              {failed > 0 && !isLive
                ? "Run failed before metrics were captured."
                : "Benchmark may still be running."}
            </p>
          )}
        </CardBody>
      </Card>

      {logLines.length > 0 && (
        <Card>
          <CardHeader>
            <button
              type="button"
              onClick={() => setLogOpen((v) => !v)}
              className="flex w-full items-center gap-2 text-left"
            >
              {logOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <CardTitle>Log ({logLines.length})</CardTitle>
            </button>
          </CardHeader>
          {logOpen && (
            <CardBody>
              <div className="max-h-96 overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-xs text-green-400">
                {logLines.map((line, i) => (
                  <div key={i} className="whitespace-pre-wrap">
                    {line}
                  </div>
                ))}
                <div ref={logBottomRef} />
              </div>
            </CardBody>
          )}
        </Card>
      )}
    </div>
  );
}

/** Render a tool-eval-bench consolidated result (final score, safety gate, and per-scenario detail). */
function ToolEvalResults({ c }: { c: Record<string, any> }) {
  const scores = (c.scores ?? {}) as Record<string, any>;
  const safetyGate = (c.safety_gate ?? {}) as Record<string, any>;

  const finalScore = c.final_score ?? scores.final_score;
  // tool-eval-bench writes `rating` as a plain string ("★★★★★ Excellent"); some
  // shapes use {stars, label}. Render whichever is present.
  const rawRating: unknown = c.rating ?? scores.rating;
  const ratingLabel =
    typeof rawRating === "string" && rawRating.length > 0
      ? rawRating
      : rawRating && typeof rawRating === "object"
        ? `${stars((rawRating as { stars?: number }).stars ?? 0)} ${(rawRating as { label?: string }).label ?? ""}`.trim() || undefined
        : undefined;
  const deployability = c.deployability ?? scores.deployability;
  const responsiveness = c.responsiveness ?? scores.responsiveness;
  const totalScenarios = c.total_scenarios ?? scores.total_scenarios;
  const categoryScores: any[] = Array.isArray(scores.category_scores) ? scores.category_scores : [];
  const scenarioResults: any[] = Array.isArray(scores.scenario_results) ? scores.scenario_results : [];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <MetricTile label="Final score" value={fmtNum(finalScore)} />
        <MetricTile label="Rating" value={ratingLabel ?? "—"} />
        <MetricTile label="Deployability" value={fmtPct(deployability)} />
        <MetricTile label="Responsiveness" value={fmtPct(responsiveness)} />
      </div>

      {safetyGate.passed !== undefined && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={safetyGate.passed ? "green" : "red"}>
            {safetyGate.passed ? "Safety passed" : "Safety failed"}
          </Badge>
          {Array.isArray(safetyGate.warnings) && safetyGate.warnings.length > 0 && (
            <span className="text-xs text-amber-600 dark:text-amber-400">{safetyGate.warnings.join("; ")}</span>
          )}
        </div>
      )}

      {categoryScores.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-left text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                <th className="py-1.5 pr-3">Category</th>
                <th className="py-1.5 pr-3">Score</th>
                <th className="py-1.5 pr-3">%</th>
                <th className="py-1.5">Pass / Partial / Fail</th>
              </tr>
            </thead>
            <tbody>
              {categoryScores.map((row, i) => (
                <tr key={i} className="border-b border-zinc-100 dark:border-zinc-800/60">
                  <td className="py-1.5 pr-3 font-medium">{row.label ?? row.category ?? "—"}</td>
                  <td className="py-1.5 pr-3 font-mono text-xs">
                    {fmtNum(row.earned)} / {fmtNum(row.max)}
                  </td>
                  <td className="py-1.5 pr-3">{fmtPct(row.percent)}</td>
                  <td className="py-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {row.pass_count ?? 0} / {row.partial_count ?? 0} / {row.fail_count ?? 0}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {scenarioResults.length > 0 && (
        <div className="overflow-x-auto">
          <p className="mb-1 text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            Scenarios ({scenarioResults.length}{totalScenarios != null ? ` of ${totalScenarios}` : ""})
          </p>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-left text-xs uppercase tracking-wide text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                <th className="py-1.5 pr-3">Scenario</th>
                <th className="py-1.5 pr-3">Status</th>
                <th className="py-1.5 pr-3">Points</th>
                <th className="py-1.5 pr-3">Duration (s)</th>
                <th className="py-1.5">Summary</th>
              </tr>
            </thead>
            <tbody>
              {scenarioResults.map((row, i) => (
                <tr key={i} className="border-b border-zinc-100 align-top dark:border-zinc-800/60">
                  <td className="py-1.5 pr-3 font-mono text-xs">{String(row.scenario_id ?? `#${i}`)}</td>
                  <td className="py-1.5 pr-3">
                    {row.status ? (
                      <Badge tone={row.status === "pass" ? "green" : row.status === "fail" ? "red" : "amber"}>
                        {String(row.status)}
                      </Badge>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-1.5 pr-3 font-mono text-xs">{fmtNum(row.points)}</td>
                  <td className="py-1.5 pr-3 font-mono text-xs">
                    {row.duration_seconds != null ? fmtNum(row.duration_seconds) : "—"}
                  </td>
                  <td className="py-1.5 text-xs text-zinc-600 dark:text-zinc-300">{row.summary ?? row.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function MetricTile({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-md border border-zinc-200 px-3 py-2 dark:border-zinc-800">
      <p className="text-xs uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{label}</p>
      <p className="mt-1 font-mono text-lg font-semibold">{value}</p>
    </div>
  );
}

function fmtNum(n: unknown): string {
  if (n == null) return "—";
  const num = Number(n);
  return Number.isFinite(num) ? String(Math.round(num * 100) / 100) : "—";
}

function fmtPct(p: unknown): string {
  if (p == null) return "—";
  const num = Number(p);
  if (!Number.isFinite(num)) return "—";
  // Percent fields may arrive as 0-1 fractions or 0-100.
  return `${Math.round((num <= 1 ? num * 100 : num) * 10) / 10}%`;
}

function stars(n: number): string {
  const clamped = Math.max(0, Math.min(5, n));
  return "★".repeat(Math.round(clamped)) + "☆".repeat(5 - Math.round(clamped));
}

function Row({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-2 text-sm">
      <span className="text-zinc-500 dark:text-zinc-400">{label}</span>
      <span className={mono ? "font-mono text-xs" : ""}>{value}</span>
    </div>
  );
}
