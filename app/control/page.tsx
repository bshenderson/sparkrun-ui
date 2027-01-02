"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowUpCircle, Lock, Pencil, Play, Power, RefreshCw, Scale, ShieldAlert, Square, Trash2 } from "lucide-react";
import { Card, CardBody } from "@/app/components/ui/Card";
import { Badge } from "@/app/components/ui/Badge";
import { AlertDialog } from "@/app/components/ui/Dialog";
import { requireEvalApi, evalSurfaceGroupLabel } from "@/app/components/recipes/evalApi";
import { EvaluateDialog } from "@/app/components/recipes/EvaluateDialog";
import type { EvalEntry } from "@/lib/schemas";

// OccupancyView types (spec §3.1): the poll emits a derived run_mode, per-host
// occupants, and the reservation view. All optional — the panel degrades to
// legacy container counts when the poll predates these fields.
type Occupant = {
  kind?: string; // spark | reserved | training | user-session | other
  name?: string; // workload id (container name, reservation id, job id)
  detail?: string; // one-line context (recipe, reason, idle time)
};

type ReservationView = {
  host: string;
  reason: string;
  set_by: string;
  since?: string;
  expires_at: string;
  status: string; // active | expired
  consistent_with_live_state?: boolean;
  discrepancy_note?: string | null;
};

type Capacity = {
  mode?: string;
  run_mode?: string; // derived: tp2 | dual_tp1 | split | idle
  worker_limit?: number;
  release_cap?: number;
  models?: string[];
  generated_at?: string;
  timestamp?: string;
  sparks?: Record<string, { containers?: number; error?: string | null }>;
  occupancy?: Record<string, Occupant[] | string>; // string form: "error: <msg>"
  reservations?: ReservationView[];
  self_heal?: boolean;
};

const RUN_MODE_LABELS: Record<string, string> = {
  tp2: "TP2 · both Sparks",
  dual_tp1: "Dual TP1 · independent per host",
  split: "Split · one host reserved",
  idle: "Idle",
};

const RUN_MODE_TONES: Record<string, "sky" | "purple" | "amber" | "neutral"> = {
  tp2: "sky",
  dual_tp1: "purple",
  split: "amber",
  idle: "neutral",
};

const SPARK_HOSTS = ["jabber1", "jabber2"] as const;

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString();
}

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
  recipe_labels?: Record<string, string>;
  host_model_labels?: Record<string, Record<string, string>>;
  allowed_actions?: string[];
  running_recipes?: string[];
  placements?: Record<string, {
    placement_key?: string; recipe?: string; host?: string; state?: string;
    reason?: string; owner?: string; instance?: string | null; adapter_port?: number | null;
  }>;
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

function placementBadgeClass(state?: string): string {
  if (state === "ready") return "border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300";
  if (state === "loading" || state === "draining" || state === "restoring")
    return "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300";
  if (state === "failed" || state === "unknown")
    return "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300";
  return "border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300";
}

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
  // GXTD-1088 — host action form state (reserve / evict) + confirm dialogs.
  const [reserveHost, setReserveHost] = useState("jabber2");
  const [reserveReason, setReserveReason] = useState("");
  const [reserveFor, setReserveFor] = useState("");
  const [evictHost, setEvictHost] = useState("jabber2");
  const [evictTarget, setEvictTarget] = useState("");
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [evictConfirm, setEvictConfirm] = useState<{ host: string; target: string } | null>(null);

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

  // GXTD-1088 — control-plane ops (reserve / unreserve / reconcile / evict)
  // share the existing admin endpoint; the dispatch layer plans a fixed
  // sparky-mode argv (no shell, no free-form arguments).
  const dispatch = useCallback(
    async (payload: Record<string, unknown>) => {
      const label = String(payload.action ?? "action");
      setPending(label);
      setNotice(null);
      try {
        const response = await fetch("/sparkrun/api/admin/sparky", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const result = (await response.json()) as ApiResponse & { code?: string };
        if (!response.ok) {
          setNotice(result.error || `Action failed (${response.status})`);
        } else if (result.job) {
          setNotice(
            `Queued ${result.job.action}${result.job.recipe ? ` ${result.job.recipe}` : ""} (job ${result.job.id})`,
          );
        }
        await refresh();
      } catch (error) {
        setNotice(error instanceof Error ? error.message : String(error));
      } finally {
        setPending(null);
      }
    },
    [refresh],
  );

  const groups = (data?.recipe_groups?.length ? data.recipe_groups : DEFAULT_GROUPS)
    .map((group) => ({
      label: group.label,
      recipes: group.recipes.filter(
        (recipe) => !data?.allowed_recipes?.length || data.allowed_recipes.includes(recipe),
      ),
    }))
    .filter((group) => group.recipes.length > 0);
  const capacity = data?.state?.capacity;
  // Standardized nomenclature supplied by the generated SparkRun catalog via
  // sparky-mode status; raw recipe ids remain the action keys.
  const recipeLabels: Record<string, string> =
    (data?.recipe_labels as Record<string, string> | undefined) ??
    ((data?.state as unknown as { recipe_labels?: Record<string, string> } | null | undefined)?.recipe_labels ?? {});
  const hostModelLabels = (data?.host_model_labels as Record<string, Record<string, string>> | undefined) ??
    ((data?.state as unknown as { host_model_labels?: Record<string, Record<string, string>> } | null | undefined)?.host_model_labels ?? {});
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
  // HL3-5 — observed placement state for enrolled SparkRun recipes (single owner:
  // sparky-mode). Shown beside each recipe so both UIs converge on the same state.
  type PlacementRow = NonNullable<ApiResponse["placements"]>[string];
  const statePlacements = (data?.state as unknown as { placements?: Record<string, PlacementRow> } | null | undefined)?.placements;
  const placementByRecipe = new Map<string, PlacementRow>();
  for (const row of Object.values(data?.placements ?? statePlacements ?? {}) as PlacementRow[]) {
    if (row && typeof row === "object" && row.recipe) placementByRecipe.set(row.recipe, row);
  }
  // GXTD-1088 — derived fleet view per OccupancyView.
  const activeReservations = (capacity?.reservations ?? []).filter((r) => r.status !== "expired");
  const reservedHosts = new Set(activeReservations.map((r) => r.host));

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight">
            <Power size={20} /> Sparky Control
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Admin-only controls. Every action runs sparky-mode for a validated Spark recipe;
            arbitrary containers and non-validated recipes are rejected. Host reservations are
            advisory holds — reservable, auto-expiring, machine-reconcileable.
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
            {capacity?.run_mode && (
              <Badge tone={RUN_MODE_TONES[capacity.run_mode] ?? "neutral"}>
                {RUN_MODE_LABELS[capacity.run_mode] ?? capacity.run_mode}
              </Badge>
            )}
            {capacity?.mode ? (
              <Badge tone={capacity.mode === "loading" ? "amber" : "sky"}>
                mode {capacity.mode}
              </Badge>
            ) : null}
            {capacity?.worker_limit !== undefined && (
              <Badge tone="neutral">worker limit {capacity.worker_limit}</Badge>
            )}
            {capacity?.release_cap !== undefined && (
              <Badge tone="neutral">release cap {capacity.release_cap}</Badge>
            )}
            <span className="ml-auto font-mono text-xs text-zinc-500">
              {capacity?.generated_at ?? capacity?.timestamp
                ? `updated ${capacity?.generated_at ?? capacity?.timestamp}`
                : "no poll data"}
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <div className="text-xs text-zinc-500">Models served (jabber1:8000)</div>
              <div className="mt-1 break-words font-mono text-xs">
                {capacity?.models?.length
                  ? capacity.models.map((model) => hostModelLabels.jabber1?.[model] ?? model).join(", ")
                  : "—"}
              </div>
            </div>
            <div>
              <div className="text-xs text-zinc-500">Last capacity update</div>
              <div className="mt-1 font-mono text-xs">{capacity?.generated_at ?? capacity?.timestamp ?? "—"}</div>
            </div>
          </div>

          {/* Per-host occupancy — what is actually running, when the poll
              provides OccupancyView data; falls back to container counts. */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {SPARK_HOSTS.map((host) => {
              const occRaw = capacity?.occupancy?.[host];
              const occError = typeof occRaw === "string" ? occRaw : null;
              const occupants = Array.isArray(occRaw) ? occRaw : null;
              const spark = capacity?.sparks?.[host];
              const legacy = data?.state?.[host] as
                | { total_containers?: number; error?: string }
                | undefined;
              return (
                <section
                  key={host}
                  className={`flex flex-col gap-2 rounded-lg border p-3 ${
                    reservedHosts.has(host)
                      ? "border-amber-300 bg-amber-50/40 dark:border-amber-900 dark:bg-amber-950/20"
                      : "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                      {host}
                    </span>
                    {occError ? (
                      <Badge tone="red">probe error</Badge>
                    ) : occupants ? (
                      <Badge tone={occupants.length > 0 ? "green" : "neutral"}>
                        {occupants.length > 0 ? `${occupants.length} occupant(s)` : "idle"}
                      </Badge>
                    ) : spark?.error || legacy?.error ? (
                      <Badge tone="red">probe error</Badge>
                    ) : (
                      <Badge tone="neutral">{spark?.containers ?? legacy?.total_containers ?? "—"} containers</Badge>
                    )}
                  </div>
                  {occError ? (
                    <p className="text-xs text-red-600 dark:text-red-400">{occError}</p>
                  ) : occupants && occupants.length > 0 ? (
                    <ul className="flex flex-col gap-1.5">
                      {occupants.map((o, i) => (
                        <li key={`${o.kind ?? "?"}-${o.name ?? i}-${i}`} className="text-xs">
                          <span className="mr-1.5 inline-block rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                            {o.kind ?? "occ"}
                          </span>
                          <span className="font-mono text-zinc-800 dark:text-zinc-100">
                            {o.name ?? "(unknown)"}
                          </span>
                          {o.detail && (
                            <div className="mt-0.5 break-words text-[11px] text-zinc-500">{o.detail}</div>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : occupants ? (
                    <p className="text-xs text-zinc-500">No observed occupancy.</p>
                  ) : spark?.error || legacy?.error ? (
                    <p className="break-words text-xs text-red-600 dark:text-red-400">
                      Probe error: {spark?.error ?? legacy?.error}
                    </p>
                  ) : (
                    <p className="text-xs text-zinc-500">
                      No occupancy data yet — standing by (poll predates occupants)
                      {spark?.containers !== undefined ? ` · ${spark.containers} containers` : ""}
                      {spark?.containers === undefined && legacy?.total_containers !== undefined
                        ? ` · ${legacy.total_containers} containers`
                        : ""}
                      .
                    </p>
                  )}
                </section>
              );
            })}
          </div>

          {/* Reservation strip — advisory holds with expiry + one-tap release.
              Expired rows are pruned by the poll; the filter is defensive. */}
          <div className="flex flex-col gap-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <Lock size={13} className="text-zinc-500" />
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Reservations</span>
              <span className="text-[11px] text-zinc-500">advisory holds · auto-expire · one-tap release</span>
            </div>
            {capacity?.reservations === undefined ? (
              <p className="text-xs text-zinc-500">
                No reservation data in the current poll output yet.
              </p>
            ) : activeReservations.length === 0 ? (
              <p className="text-xs text-zinc-500">No active reservations.</p>
            ) : (
              activeReservations.map((r, i) => (
                <div
                  key={`${r.host}-${r.since}-${i}`}
                  className={`flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 text-xs ${
                    r.consistent_with_live_state
                      ? "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950/60"
                      : "border-amber-400 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30"
                  }`}
                >
                  <Badge tone="amber">{r.host}</Badge>
                  <span className="break-words text-zinc-800 dark:text-zinc-100">
                    {r.reason}
                    {r.set_by ? <span className="text-zinc-500"> · by {r.set_by}</span> : null}
                  </span>
                  <span className="text-zinc-500">expires {fmtTime(r.expires_at)}</span>
                  {r.consistent_with_live_state === false && (
                    <span className="text-amber-700 dark:text-amber-300">
                      ⚠ {r.discrepancy_note ?? "reservation does not match live state"}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => void dispatch({ action: "unreserve", host: r.host })}
                    disabled={pending !== null}
                    className="ml-auto rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    Unreserve
                  </button>
                </div>
              ))
            )}
          </div>

          {data?.output && (
            <pre className="max-h-64 overflow-auto rounded-md bg-zinc-100 p-3 font-mono text-xs dark:bg-zinc-900">
              {data.output}
            </pre>
          )}
        </CardBody>
      </Card>

      {/* GXTD-1088 — host actions: reserve / reconcile+unreserve / evict via the
          existing admin endpoint (spec §5A/§7). */}
      <Card>
        <CardBody className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Host actions</span>
            <span className="text-[11px] text-zinc-500">
              Reservations are advisory — a Start never refuses because of a hold, it reports the
              conflict and the operator decides by unsafe revalidation.
            </span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <section className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
              <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Reserve a host
              </span>
              <select
                value={reserveHost}
                onChange={(e) => setReserveHost(e.target.value)}
                className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
              >
                <option value="jabber1">jabber1</option>
                <option value="jabber2">jabber2</option>
              </select>
              <input
                value={reserveReason}
                onChange={(e) => setReserveReason(e.target.value)}
                placeholder='reason (e.g. "jupyter analytics")'
                className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
              />
              <select
                value={reserveFor}
                onChange={(e) => setReserveFor(e.target.value)}
                className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
              >
                <option value="">default duration (4h)</option>
                <option value="30m">30m</option>
                <option value="2h">2h</option>
                <option value="4h">4h</option>
                <option value="8h">8h</option>
                <option value="24h">24h</option>
              </select>
              <button
                type="button"
                disabled={pending !== null || reserveReason.trim() === ""}
                onClick={() => {
                  void dispatch({
                    action: "reserve",
                    host: reserveHost,
                    reason: reserveReason.trim(),
                    ...(reserveFor ? { for: reserveFor } : {}),
                  });
                  setReserveReason("");
                }}
                className="inline-flex items-center justify-center gap-1.5 rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-40"
              >
                <Lock size={13} /> Reserve
              </button>
            </section>
            <section className="flex flex-col gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
              <span className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Reconcile / release
              </span>
              <p className="text-xs text-zinc-500">
                Reconcile-all: machine-executed under the delegated admin identity. Releases
                idle (≥10 min) or orphaned hold claims; busy or ambiguous lanes escalate instead
                of being cleared. Idempotent.
              </p>
              <button
                type="button"
                disabled={pending !== null}
                onClick={() => setReconcileOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-zinc-300 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <Scale size={13} /> Reconcile all
              </button>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={pending !== null}
                  onClick={() => void dispatch({ action: "unreserve" })}
                  className="rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  Unreserve all
                </button>
                {SPARK_HOSTS.map((host) => (
                  <button
                    key={host}
                    type="button"
                    disabled={pending !== null}
                    onClick={() => void dispatch({ action: "unreserve", host })}
                    className="rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    {host}
                  </button>
                ))}
              </div>
            </section>
            <section className="flex flex-col gap-2 rounded-md border border-red-200 p-3 dark:border-red-950">
              <span className="text-xs font-semibold text-red-700 dark:text-red-300">
                Evict a workload (owner)
              </span>
              <p className="text-xs text-zinc-500">
                Tier-2 forced eviction: displaces a live workload mid-job. Owner-authorized only;
                live state always wins over any marker.
              </p>
              <select
                value={evictHost}
                onChange={(e) => setEvictHost(e.target.value)}
                className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-950"
              >
                <option value="jabber1">jabber1</option>
                <option value="jabber2">jabber2</option>
              </select>
              <input
                value={evictTarget}
                onChange={(e) => setEvictTarget(e.target.value)}
                placeholder="workload / recipe name"
                className="rounded-md border border-zinc-300 bg-white px-2 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
              />
              <button
                type="button"
                disabled={pending !== null || evictTarget.trim() === ""}
                onClick={() => setEvictConfirm({ host: evictHost, target: evictTarget.trim() })}
                className="inline-flex items-center justify-center gap-1.5 rounded-md border border-red-300 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40"
              >
                <ShieldAlert size={13} /> Evict…
              </button>
            </section>
          </div>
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
                    <span className="flex items-center gap-1.5 font-mono text-xs break-all" title={recipe}>
                      {runningRecipes.has(recipe) && (
                        <span
                          title="Running"
                          className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500 shadow-[0_0_6px] shadow-emerald-400/70"
                        />
                      )}
                      {recipeLabels[recipe] ?? recipe}
                      {placementByRecipe.get(recipe) && (
                        <span
                          title={`placement ${placementByRecipe.get(recipe)?.placement_key ?? ""}: ${placementByRecipe.get(recipe)?.reason ?? ""}${placementByRecipe.get(recipe)?.owner ? ` (owner ${placementByRecipe.get(recipe)?.owner})` : ""}`}
                          className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] ${placementBadgeClass(placementByRecipe.get(recipe)?.state)}`}
                        >
                          {placementByRecipe.get(recipe)?.state}
                        </span>
                      )}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void runAction("start", recipe)}
                        disabled={pending !== null || runningRecipes.has(recipe) || ["loading", "draining", "restoring"].includes(placementByRecipe.get(recipe)?.state ?? "")}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                      >
                        <Play size={13} /> Start
                      </button>
                      <button
                        type="button"
                        onClick={() => void runAction("stop", recipe)}
                        disabled={pending !== null || (!runningRecipes.has(recipe) && placementByRecipe.get(recipe)?.state !== "ready")}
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
              const label = evalSurfaceGroupLabel(entry.surface, entry.preferred_host);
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
                              {recipeLabels[entry.name] ?? entry.name}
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
                              disabled={pending !== null || runningRecipes.has(entry.name) || (entry.surface === "tp2" && runningRecipes.size > 0)}
                              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                            >
                              <Play size={13} /> Start
                            </button>
                            <button
                              type="button"
                              onClick={() => void runAction("stop", entry.name)}
                              disabled={pending !== null || !runningRecipes.has(entry.name)}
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

      {reconcileOpen && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setReconcileOpen(false)}
          title="Reconcile all lanes?"
          description="Machine-executed release under the delegated admin identity. Clears hold claims observed idle for 10+ minutes or orphaned; physically-busy or ambiguous lanes escalate for a decision instead of being cleared. Idempotent."
          confirmLabel="Reconcile"
          cancelLabel="Cancel"
          onConfirm={async () => {
            setReconcileOpen(false);
            await dispatch({ action: "reconcile" });
          }}
        />
      )}

      {evictConfirm && (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setEvictConfirm(null)}
          title={`Evict ${evictConfirm.target} on ${evictConfirm.host}?`}
          description="Forced eviction tears down this live workload now, even mid-job. This is an owner decision — no marker or reservation is involved; live state wins."
          confirmLabel="Evict workload"
          cancelLabel="Cancel"
          destructive
          onConfirm={async () => {
            const target = evictConfirm;
            setEvictConfirm(null);
            await dispatch({ action: "evict", host: target.host, target: target.target, confirm: true });
          }}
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
