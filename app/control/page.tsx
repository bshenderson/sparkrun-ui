"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowUpCircle, Pencil, Play, Power, RefreshCw, Square, Trash2 } from "lucide-react";
import { Card, CardBody } from "@/app/components/ui/Card";
import { Badge } from "@/app/components/ui/Badge";
import { AlertDialog } from "@/app/components/ui/Dialog";
import { requireEvalApi, evalSurfaceGroupLabel } from "@/app/components/recipes/evalApi";
import { EvaluateDialog } from "@/app/components/recipes/EvaluateDialog";
import type { EvalEntry } from "@/lib/schemas";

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
  running_recipes?: string[];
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
  // Eval lane (local collection): rows grouped between Validated recipes and
  // Recent jobs. `evaluated` rows stay here until a successful start +
  // Promote moves them into the static validated groups above.
  const [evalEntries, setEvalEntries] = useState<EvalEntry[] | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [evalPending, setEvalPending] = useState<string | null>(null);
  const [promoteTarget, setPromoteTarget] = useState<EvalEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EvalEntry | null>(null);
  const [editTarget, setEditTarget] = useState<EvalEntry | null>(null);

  const loadEvalEntries = useCallback(async () => {
    try {
      setEvalEntries(await requireEvalApi().list());
      setEvalError(null);
    } catch (error) {
      setEvalError(error instanceof Error ? error.message : String(error));
    }
  }, []);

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

  useEffect(() => {
    void loadEvalEntries();
    const timer = setInterval(() => void loadEvalEntries(), 8000);
    return () => clearInterval(timer);
  }, [loadEvalEntries]);

  const toError = (error: unknown) => (error instanceof Error ? error.message : String(error));

  const confirmPromote = async (name: string) => {
    setEvalPending(`promote:${name}`);
    try {
      await requireEvalApi().promote({ name });
      setNotice(`Promoted ${name} — it now appears in the validated group above.`);
      await loadEvalEntries();
      await refresh();
    } catch (error) {
      setNotice(`Promote failed: ${toError(error)}`);
    } finally {
      setEvalPending(null);
    }
  };

  const confirmDelete = async (name: string) => {
    setEvalPending(`remove:${name}`);
    try {
      await requireEvalApi().remove({ name });
      setNotice(`Deleted ${name} from the local eval collection.`);
      await loadEvalEntries();
    } catch (error) {
      setNotice(`Delete failed: ${toError(error)}`);
    } finally {
      setEvalPending(null);
    }
  };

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
  // Running state comes from BOTH transient control-page jobs AND real cluster state —
  // recipes whose model is actually up on a host (route's running_recipes). This keeps the
  // row emphasis + Start/Stop enablement correct even for workloads deployed via
  // systemd/host rather than a tracked control-page start.
  const runningRecipes = new Set<string>([
    ...(data?.jobs ?? [])
      .filter((job) => job.state === "running" && job.recipe)
      .map((job) => job.recipe as string),
    ...(data?.running_recipes ?? []),
  ]);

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
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 ${runningRecipes.has(recipe) ? "border-sky-300 bg-sky-50 dark:border-sky-800 dark:bg-sky-950/40" : "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/60"}`}
                  >
                    <span className="flex items-center gap-1.5 font-mono text-xs break-all">
                      {runningRecipes.has(recipe) && (
                        <span
                          title="Running"
                          className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500 shadow-[0_0_6px] shadow-emerald-400/70"
                        />
                      )}
                      {recipe}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void runAction("start", recipe)}
                        disabled={pending !== null || runningRecipes.has(recipe)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                      >
                        <Play size={13} /> Start
                      </button>
                      <button
                        type="button"
                        onClick={() => void runAction("stop", recipe)}
                        disabled={pending !== null || !runningRecipes.has(recipe)}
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

      {/* Evaluation lane — local collection recipes, evaluated until promoted. */}
      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Evaluation recipes</h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Local eval collection. <span className="font-mono">evaluated</span> rows live here; after a
            successful Start, Promote moves the recipe into the matching TP / host group above.
          </p>
        </div>
        {evalError && (
          <Card className="border-red-300 bg-red-50 dark:border-red-900 dark:bg-red-950/40">
            <CardBody className="text-sm text-red-900 dark:text-red-200">
              <span className="font-mono text-xs">{evalError}</span>
            </CardBody>
          </Card>
        )}
        {evalEntries === null && !evalError && (
          <Card>
            <CardBody className="p-4 text-sm text-zinc-500">Loading eval collection…</CardBody>
          </Card>
        )}
        {evalEntries !== null && !evalError && evalEntries.length === 0 && (
          <Card>
            <CardBody className="text-sm text-zinc-500">
              No eval recipes yet. On the{" "}
              <a href="/recipes" className="text-sky-600 underline hover:text-sky-500 dark:text-sky-400">
                Recipes
              </a>{" "}
              page, use the{" "}
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Not installed</span> section and pick{" "}
              <span className="font-medium text-zinc-700 dark:text-zinc-300">Evaluate</span> on a model that is not
              installed yet.
            </CardBody>
          </Card>
        )}
        {evalEntries !== null &&
          !evalError &&
          (() => {
            const evaluated = evalEntries.filter((entry) => entry.flow === "evaluated");
            if (evaluated.length === 0) {
              return (
                <Card>
                  <CardBody className="text-sm text-zinc-500">
                    All recipes in the local collection are validated (shown in the groups above).
                  </CardBody>
                </Card>
              );
            }
            const groups = new Map<string, EvalEntry[]>();
            for (const entry of evaluated) {
              const label = evalSurfaceGroupLabel(entry.surface);
              const list = groups.get(label) ?? [];
              list.push(entry);
              groups.set(label, list);
            }
            return (
              <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                {[...groups.entries()].map(([label, entries]) => (
                  <section
                    key={label}
                    className="flex flex-col gap-3 rounded-lg border border-zinc-200 bg-zinc-50/60 p-3 dark:border-zinc-800 dark:bg-zinc-900/40"
                  >
                    <h3 className="font-mono text-xs font-semibold tracking-wide text-zinc-700 dark:text-zinc-300">
                      {label}
                    </h3>
                    <div className="flex flex-col gap-2">
                      {entries.map((entry) => (
                        <div
                          key={entry.name}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950/60"
                        >
                          <div className="flex min-w-0 flex-col gap-1">
                            <span className="break-all font-mono text-xs" title={entry.name}>
                              {entry.name}
                            </span>
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge tone={entry.surface === "tp2" ? "sky" : "purple"}>
                                {entry.surface === "tp2" ? "TP2" : entry.surface === "tp1" ? "TP1" : "unknown surface"}
                              </Badge>
                              <Badge tone={entry.last_run_success ? "green" : "amber"}>
                                {entry.last_run_success ? "last run ok" : "no successful run yet"}
                              </Badge>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void runAction("start", entry.name)}
                              disabled={pending !== null || runningRecipes.size > 0}
                              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                            >
                              <Play size={13} /> Start
                            </button>
                            <button
                              type="button"
                              onClick={() => void runAction("stop", entry.name)}
                              disabled={pending !== null || runningRecipes.size > 0}
                              className="inline-flex items-center gap-1.5 rounded-md border border-red-300 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40"
                            >
                              <Square size={12} /> Stop
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditTarget(entry)}
                              disabled={evalPending !== null}
                              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                            >
                              <Pencil size={12} /> Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setPromoteTarget(entry)}
                              disabled={!entry.last_run_success || evalPending !== null}
                              title={
                                entry.last_run_success
                                  ? "Move into the validated groups above"
                                  : "Requires a successful start first"
                              }
                              className="inline-flex items-center gap-1.5 rounded-md border border-sky-300 px-2.5 py-1.5 text-xs font-medium text-sky-700 hover:bg-sky-50 disabled:opacity-40 dark:border-sky-900 dark:text-sky-300 dark:hover:bg-sky-950/40"
                            >
                              <ArrowUpCircle size={13} /> Promote
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(entry)}
                              disabled={evalPending !== null}
                              className="inline-flex items-center gap-1.5 rounded-md border border-red-300 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40"
                            >
                              <Trash2 size={12} /> Delete
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            );
          })()}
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

      {editTarget && (
        <EvaluateDialog
          recipeName={editTarget.name}
          editMode
          onOpenChange={(o) => !o && setEditTarget(null)}
          onSaved={() => { void loadEvalEntries(); }}
        />
      )}

      {promoteTarget && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setPromoteTarget(null)}
          title={`Promote ${promoteTarget.name}?`}
          description="Moves this recipe from the local eval collection into the validated groups above. It requires a successful start first."
          confirmLabel="Proceed"
          cancelLabel="Cancel"
          onConfirm={async () => { await confirmPromote(promoteTarget.name); setPromoteTarget(null); }}
        />
      )}

      {deleteTarget && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setDeleteTarget(null)}
          title={`Delete ${deleteTarget.name}?`}
          description="Removes this recipe from the local eval collection. This cannot be undone."
          confirmLabel="Delete"
          cancelLabel="Cancel"
          destructive
          onConfirm={async () => { await confirmDelete(deleteTarget.name); setDeleteTarget(null); }}
        />
      )}
    </div>
  );
}
