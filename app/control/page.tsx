"use client";

import { useCallback, useEffect, useState } from "react";
import { Play, Power, RefreshCw, Square } from "lucide-react";
import { Card, CardBody } from "@/app/components/ui/Card";
import { Badge } from "@/app/components/ui/Badge";

type Capacity = {
  mode?: string;
  worker_limit?: number;
  models?: string[];
  timestamp?: string;
  sparks?: Record<string, { containers?: number; error?: string | null }>;
};

type SparkyState = {
  capacity?: Capacity;
  capacity_error?: string;
  jabber1?: { total_containers?: number; error?: string; solo_entries?: unknown[] };
  jabber2?: { total_containers?: number; error?: string; solo_entries?: unknown[] };
};

type Job = {
  id: string;
  action: string;
  recipe: string | null;
  state: "running" | "succeeded" | "failed";
  started_at: string;
  finished_at: string | null;
  exit_code: number | null;
  output: string;
  error: string | null;
};

type RecipeGroup = {
  label: string;
  recipes: string[];
};

type ApiResponse = {
  ok?: boolean;
  state?: SparkyState | null;
  output?: string | null;
  error?: string | null;
  exit_code?: number | null;
  job?: Job;
  jobs?: Job[];
  allowed_recipes?: string[];
  recipe_groups?: RecipeGroup[];
  allowed_actions?: string[];
};

const DEFAULT_GROUPS: RecipeGroup[] = [
  {
    label: "Jabber1+Jabber2 - TP2",
    recipes: [
      "qwen38-flash-next-tp2",
      "minimax-m25-tp2",
      "gemma4-26b-tp2",
      "deepseek1214-tp2",
    ],
  },
  {
    label: "Jabber1 - TP1",
    recipes: ["h48-v54-shared-v1"],
  },
  {
    label: "Jabber2 - TP1",
    recipes: ["nemotron35-bolt-tp1", "qwen38-flash-next-h48-v54-jabber2-tp1"],
  },
];

export default function ControlPage() {
  const [data, setData] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/sparkrun/api/admin/sparky", { cache: "no-store" });
      const payload = (await response.json()) as ApiResponse;
      setData(payload);
      if (!response.ok) {
        setNotice(payload.error || `Status request failed (${response.status})`);
      } else if (!pending) {
        setNotice(null);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  }, [pending]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 8000);
    return () => clearInterval(timer);
  }, [refresh]);

  const runAction = async (action: "start" | "stop", recipe: string) => {
    setPending(`${action}:${recipe}`);
    setNotice(null);
    try {
      const response = await fetch("/sparkrun/api/admin/sparky", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, recipe }),
      });
      const payload = (await response.json()) as ApiResponse;
      if (!response.ok) {
        setNotice(payload.error || `Action failed (${response.status})`);
      } else if (payload.job) {
        setNotice(`Queued ${action} ${recipe} (job ${payload.job.id})`);
      }
      await refresh();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setPending(null);
    }
  };

  const groups = (data?.recipe_groups?.length ? data.recipe_groups : DEFAULT_GROUPS)
    .map((group) => ({
      label: group.label,
      recipes: group.recipes.filter(
        (recipe) => !data?.allowed_recipes?.length || data.allowed_recipes.includes(recipe),
      ),
    }))
    .filter((group) => group.recipes.length > 0);
  const capacity = data?.state?.capacity;
  const running = data?.jobs?.find((job) => job.state === "running") ?? null;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Power size={20} /> Sparky Control
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Admin-only controls. Every action runs sparky-mode for a validated Spark recipe;
            arbitrary containers and non-validated recipes are rejected.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="inline-flex items-center gap-2 rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
          disabled={loading}
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      {notice && (
        <Card className="border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/40">
          <CardBody className="text-sm text-amber-900 dark:text-amber-200">{notice}</CardBody>
        </Card>
      )}

      <Card>
        <CardBody className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Current state</span>
            <Badge tone={capacity?.mode === "loading" ? "amber" : "sky"}>
              mode {capacity?.mode ?? "unknown"}
            </Badge>
            {capacity?.worker_limit !== undefined && (
              <Badge tone="neutral">worker limit {capacity.worker_limit}</Badge>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
            <div>
              <div className="text-xs text-zinc-500">Models</div>
              <div className="mt-1 break-words font-mono text-xs">
                {capacity?.models?.length ? capacity.models.join(", ") : "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Sparks</div>
              <div className="mt-1 space-y-1 font-mono text-xs">
                <div>
                  jabber1: {data?.state?.jabber1?.error ? `error: ${data.state.jabber1.error}` : `${data?.state?.jabber1?.total_containers ?? "—"} running`}
                </div>
                <div>
                  jabber2: {data?.state?.jabber2?.error ? `error: ${data.state.jabber2.error}` : `${data?.state?.jabber2?.total_containers ?? "—"} running`}
                </div>
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Last capacity update</div>
              <div className="mt-1 font-mono text-xs">{capacity?.timestamp ?? "—"}</div>
            </div>
          </div>
          {data?.output && (
            <pre className="max-h-64 overflow-auto rounded-md bg-zinc-100 p-3 font-mono text-xs dark:bg-zinc-900">
              {data.output}
            </pre>
          )}
        </CardBody>
      </Card>

      <div className="flex flex-col gap-3">
        <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Validated recipes</h2>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          {groups.map((group) => (
            <section
              key={group.label}
              className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40"
            >
              <h3 className="font-mono text-xs font-semibold tracking-wide text-zinc-700 dark:text-zinc-300">
                {group.label}
              </h3>
              <div className="flex flex-col gap-2">
                {group.recipes.map((recipe) => (
                  <div
                    key={recipe}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950/60"
                  >
                    <span className="font-mono text-xs break-all">{recipe}</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void runAction("start", recipe)}
                        disabled={pending !== null || running !== null}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                      >
                        <Play size={13} /> Start
                      </button>
                      <button
                        type="button"
                        onClick={() => void runAction("stop", recipe)}
                        disabled={pending !== null || running !== null}
                        className="inline-flex items-center gap-1.5 rounded-md border border-red-300 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40"
                      >
                        <Square size={12} /> Stop
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Recent jobs</h2>
        {!data?.jobs?.length ? (
          <Card>
            <CardBody className="p-4 text-sm text-zinc-500">No control actions run yet.</CardBody>
          </Card>
        ) : (
          data.jobs.map((job) => (
            <Card key={job.id}>
              <CardBody className="flex flex-col gap-2 p-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={job.state === "failed" ? "red" : job.state === "running" ? "amber" : "green"}>
                    {job.state}
                  </Badge>
                  <span className="font-mono text-xs">
                    {job.action} {job.recipe ?? ""} · job {job.id}
                  </span>
                  <span className="text-xs text-zinc-500">{job.started_at}</span>
                </div>
                {job.error && <div className="text-xs text-red-600 dark:text-red-400">{job.error}</div>}
                {job.output && (
                  <pre className="max-h-48 overflow-auto rounded-md bg-zinc-100 p-2 font-mono text-xs dark:bg-zinc-900">
                    {job.output}
                  </pre>
                )}
              </CardBody>
            </Card>
          ))
        )}
      </div>
    </div>
  );
}
