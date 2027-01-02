import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  ALLOWED_ACTIONS,
  ALLOWED_RECIPES,
  VALIDATED_RECIPE_GROUPS,
  ControlError,
  actionTimeoutMs,
  isAdminGroups,
  planSparkyCommand,
} from "@/lib/sparky-control.mjs";
import {
  listEntries,
  markEvalRun,
  resolveCollectionRoot,
  type EvalRecipeEntry,
} from "@/lib/eval-collection";
import { evalGroupLabel as groupLabelFor } from "@/lib/eval-group-label";
import { buildBenchArgs } from "@/lib/bench";
import type { BenchLaunchBody } from "@/lib/bench";
import { startBenchmark } from "@/lib/sparkrun";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

type JobStore = Map<string, Job>;
const globalJobs = globalThis as typeof globalThis & { __sparkyControlJobs?: JobStore };
const jobs = globalJobs.__sparkyControlJobs ?? (globalJobs.__sparkyControlJobs = new Map<string, Job>());

type Group = { label: string; recipes: string[] };

function trimOutput(value: string, max = 20000): string {
  return value.length > max ? value.slice(-max) : value;
}

/** Recipe → model map for validated/known recipes whose model isn't always present in the
 * eval collection (mirrors sparky-mode's KNOWN_MODELS). Used to attribute a live running
 * model back to a control-page recipe so real cluster state drives emphasis + Start/Stop. */
const KNOWN_RECIPE_MODELS: Record<string, string> = {
  "qwen38-flash-next-tp1": "myllmbox/Qwen3.8-Flash-Next-hibrid48",
  "h48-v54-shared-v1": "myllmbox/Qwen3.8-Flash-Next-hibrid48",
  "qwen38-flash-next-h48-v54-jabber2-tp1": "myllmbox/Qwen3.8-Flash-Next-hibrid48",
  "qwen38-flash-next-tp2": "local-inference-lab/Qwen3.8-Flash-Next-NVFP4",
  "minimax-m25-tp2": "cyankiwi/MiniMax-M2.5-AWQ-4bit",
  "gemma4-26b-tp2": "nvidia/Gemma-4-26B-A4B-NVFP4",
  "nemotron35-bolt-tp1": "nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB",
};

function recipeModelOf(name: string, entries: EvalRecipeEntry[]): string | undefined {
  return entries.find((entry) => entry.name === name)?.model ?? KNOWN_RECIPE_MODELS[name];
}

/** Best-effort map of currently-running models (capacity file / per-host state) back to
 * recipe names. Feeds control-page running emphasis + Start/Stop enablement from real
 * cluster state, not just transient control-page jobs.
 *
 * Prefers the precise `running_recipes` list emitted by sparky-mode's status, which resolves
 * each live workload to its actual recipe (per-workload identity first) and avoids flagging
 * every recipe that merely shares a model with one that is up. Falls back to local model-name
 * matching only when that field is absent. */
function readRunningRecipes(sparkyState: Record<string, any> | null, entries: EvalRecipeEntry[]): string[] {
  const precise = Array.isArray(sparkyState?.running_recipes) ? sparkyState.running_recipes : [];
  if (precise.length > 0) return [...new Set(precise.map((name) => String(name)))];
  // Fallback: model-name matching, used only when sparky-mode did not emit running_recipes.
  const runningModels = new Set<string>();
  for (const model of sparkyState?.capacity?.models ?? []) runningModels.add(String(model));
  // Belt-and-suspenders: also pick up per-host served models when present in solo_entries.
  for (const host of ["jabber1", "jabber2"]) {
    const list = Array.isArray(sparkyState?.[host]?.solo_entries) ? sparkyState[host].solo_entries : [];
    for (const entry of list as any[]) {
      const model = String(entry?.served_model_name ?? entry?.meta?.model ?? "");
      if (model) runningModels.add(model);
    }
  }
  if (runningModels.size === 0) return [];
  const names = new Set<string>([...ALLOWED_RECIPES, ...entries.map((entry) => entry.name), ...Object.keys(KNOWN_RECIPE_MODELS)]);
  const out: string[] = [];
  for (const name of names) {
    const model = recipeModelOf(name, entries);
    if (model && runningModels.has(model)) out.push(name);
  }
  return [...new Set(out)];
}

function adminDenied(groups: string | null): NextResponse | null {
  if (!isAdminGroups(groups)) {
    return NextResponse.json({ ok: false, error: "homelab-admins group required" }, { status: 403 });
  }
  return null;
}

function runSparky(
  args: string[],
  timeoutMs: number,
  maxOutput = 20000,
): Promise<{ code: number | null; output: string; error: string | null }> {
  return new Promise((resolve) => {
    let output = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: { code: number | null; output: string; error: string | null }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(args[0], args.slice(1), { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    timer = setTimeout(() => {
      child.kill("SIGTERM");
      const kill = setTimeout(() => child.kill("SIGKILL"), 5000);
      kill.unref();
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      output = trimOutput(output + String(chunk), maxOutput);
    });
    child.stderr?.on("data", (chunk) => {
      output = trimOutput(output + String(chunk), maxOutput);
    });
    child.on("error", (error) => {
      finish({ code: null, output, error: error.message });
    });
    child.on("close", (code) => {
      finish({ code, output, error: code === 0 ? null : `sparky-mode exited ${code}` });
    });
  });
}

async function readStatus() {
  const plan = planSparkyCommand({ action: "status" });
  // status is one JSON document and grows with every placement/recipe;
  // keep the whole thing so JSON.parse does not fail on a tail slice.
  const result = await runSparky(plan.args, 90_000, 2_000_000);
  let state: unknown = null;
  try {
    state = JSON.parse(result.output);
  } catch {
    state = null;
  }
  return {
    ok: result.error === null || state !== null,
    state,
    output: state === null ? result.output : null,
    exit_code: result.code,
    error: result.error && state === null ? result.error : null,
  };
}

function recentJobs() {
  return [...jobs.values()].slice(-12).reverse();
}

/** Read the local eval collection (SPARKRUN_REGISTRY_PATH or default). */
async function loadEvalEntries(): Promise<EvalRecipeEntry[]> {
  const root = resolveCollectionRoot();
  if (!root) return [];
  try {
    return await listEntries(root);
  } catch {
    return [];
  }
}

/** Pick the TP/host group label an eval entry belongs to (mirrors
 * app/components/recipes/evalApi.ts so promoted recipes land in the
 * matching validated sub-panel). TP1 entries pin to the jabber2 default. */
function evalGroupLabel(entry: EvalRecipeEntry): string {
  return groupLabelFor({ surface: entry.surface, preferred_host: entry.preferred_host });
}

/** Merge validated eval entry names into the frozen validated groups and
 * build the combined allowlist (static + evaluated + validated eval names). */
function mergeEvalGroups(entries: EvalRecipeEntry[]): {
  groups: Group[];
  names: string[];
} {
  const staticNames = new Set<string>(ALLOWED_RECIPES);
  const groups: Group[] = VALIDATED_RECIPE_GROUPS.map((group) => ({
    label: group.label,
    recipes: [...group.recipes],
  }));
  const names: string[] = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!name || staticNames.has(name) || names.includes(name)) continue;
    names.push(name);
    if (entry.flow === "validated") {
      const label = evalGroupLabel(entry);
      const group = groups.find((candidate) => candidate.label === label);
      if (group) {
        if (!group.recipes.includes(name)) group.recipes.push(name);
      } else {
        groups.push({ label, recipes: [name] });
      }
    }
  }
  return { groups, names };
}

export async function GET(request: Request) {
  const denied = adminDenied(request.headers.get("x-authentik-groups"));
  if (denied) return denied;
  const status = await readStatus();
  const entries = await loadEvalEntries();
  const { groups, names } = mergeEvalGroups(entries);
  const running_recipes = readRunningRecipes(status.state ?? {}, entries);
  // HL3-5: surface observed placement state (single owner: sparky-mode) so the
  // control page shows the same recipe/host/instance/state as llama-swap's UI.
  const stateObj = status.state as Record<string, unknown> | undefined;
  const placements = stateObj?.placements ?? {};
  const recipe_labels = stateObj?.recipe_labels ?? {};
  const host_model_labels = stateObj?.host_model_labels ?? {};
  return NextResponse.json({
    ...status,
    placements,
    recipe_labels,
    host_model_labels,
    allowed_recipes: [...ALLOWED_RECIPES, ...names],
    recipe_groups: groups,
    allowed_actions: ALLOWED_ACTIONS,
    jobs: recentJobs(),
    running_recipes,
  });
}

export async function POST(request: Request) {
  const denied = adminDenied(request.headers.get("x-authentik-groups"));
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }

  // GXTD-1092 — scoped benchmark launch (admin-only), reusing this route's
  // x-authentik-groups gate. Distinct from the sparky control actions below;
  // does not touch the frozen read-only oRPC contract.
  if (body && typeof body === "object" && (body as { action?: unknown }).action === "run_benchmark") {
    try {
      const args = buildBenchArgs(body as BenchLaunchBody);
      const { id } = await startBenchmark(args, 30_000);
      return NextResponse.json({ ok: true, id });
    } catch (err) {
      return NextResponse.json(
        { ok: false, error: err instanceof Error ? err.message : String(err) },
        { status: 422 },
      );
    }
  }

  // Eval-collection entries are added to the sparky allowlist on every
  // request so a promoted recipe is controlable without a server restart.
  const evalEntries = await loadEvalEntries();
  const { groups, names } = mergeEvalGroups(evalEntries);

  try {
    const plan = planSparkyCommand(body, { evalRecipeNames: names });
    if (plan.action === "start" || plan.action === "stop") {
      const trial = evalEntries.find((entry) => entry.name === plan.recipe && entry.flow === "evaluated");
      if (trial) {
        const hosts = trial.surface === "tp2" ? "jabber1,jabber2" : trial.preferred_host ?? "jabber2";
        if (!["jabber1", "jabber2", "jabber1,jabber2"].includes(hosts)) {
          throw new ControlError("Invalid trial host in the UI recipe", 400, "invalid_request");
        }
        plan.args.push("--expect-hosts", hosts);
      }
    }
    if (plan.action === "status") {
      const status = await readStatus();
      return NextResponse.json(status);
    }

    const active = [...jobs.values()].find((job) => job.state === "running");
    if (active) {
      return NextResponse.json(
        { ok: false, error: "another Sparky control action is already running", job: active },
        { status: 409 },
      );
    }

    const job: Job = {
      id: randomUUID().slice(0, 8),
      action: plan.action,
      // GXTD-1088: host-scoped ops (reserve/unreserve/evict) carry no recipe —
      // surface the host (and evict target) in the recent-jobs row instead.
      recipe:
        plan.recipe ??
        (plan.action === "evict"
          ? `${plan.host} / ${plan.target}`
          : plan.host),
      state: "running",
      started_at: new Date().toISOString(),
      finished_at: null,
      exit_code: null,
      output: "",
      error: null,
    };
    jobs.set(job.id, job);
    while (jobs.size > 20) {
      const oldest = jobs.keys().next().value;
      if (oldest === undefined) break;
      jobs.delete(oldest);
    }

    // GXTD-1088: per-action timeouts (start/evict may drain GPU memory).
    const timeoutMs = actionTimeoutMs(plan.action);
    const isEvalRecipe = plan.recipe !== null && names.includes(plan.recipe);
    void runSparky(plan.args, timeoutMs).then((result) => {
      job.state = result.error === null ? "succeeded" : "failed";
      job.exit_code = result.code;
      job.output = result.output;
      job.error = result.error;
      job.finished_at = new Date().toISOString();
      // Record a successful start in the eval collection so the recipe can
      // be promoted. Never run on failure (failure would keep the prior
      // last-run value; op 7: SUCCESS only).
      if (plan.action === "start" && result.error === null && isEvalRecipe && plan.recipe !== null) {
        void markEvalRun(undefined, plan.recipe, true).catch(() => {
          /* best-effort: eval collection write failure must not fail the job */
        });
      }
    });

    return NextResponse.json(
      {
        ok: true,
        job,
        allowed_recipes: [...ALLOWED_RECIPES, ...names],
        recipe_groups: groups,
        allowed_actions: ALLOWED_ACTIONS,
      },
      { status: 202 },
    );
  } catch (error) {
    if (error instanceof ControlError) {
      return NextResponse.json(
        { ok: false, error: error.message, code: error.code },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
