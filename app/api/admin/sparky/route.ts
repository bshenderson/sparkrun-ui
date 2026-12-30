import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import {
  ALLOWED_ACTIONS,
  ALLOWED_RECIPES,
  VALIDATED_RECIPE_GROUPS,
  ControlError,
  isAdminGroups,
  planSparkyCommand,
} from "@/lib/sparky-control.mjs";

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

function trimOutput(value: string): string {
  return value.length > 20000 ? value.slice(-20000) : value;
}

function adminDenied(groups: string | null): NextResponse | null {
  if (!isAdminGroups(groups)) {
    return NextResponse.json({ ok: false, error: "homelab-admins group required" }, { status: 403 });
  }
  return null;
}

function runSparky(args: string[], timeoutMs: number): Promise<{ code: number | null; output: string; error: string | null }> {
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
      output = trimOutput(output + String(chunk));
    });
    child.stderr?.on("data", (chunk) => {
      output = trimOutput(output + String(chunk));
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
  const result = await runSparky(plan.args, 90_000);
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

export async function GET(request: Request) {
  const denied = adminDenied(request.headers.get("x-authentik-groups"));
  if (denied) return denied;
  const status = await readStatus();
  return NextResponse.json({
    ...status,
    allowed_recipes: ALLOWED_RECIPES,
    recipe_groups: VALIDATED_RECIPE_GROUPS,
    allowed_actions: ALLOWED_ACTIONS,
    jobs: recentJobs(),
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

  try {
    const plan = planSparkyCommand(body);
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
      recipe: plan.recipe,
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

    const timeoutMs = plan.action === "start" ? 1_800_000 : 660_000;
    void runSparky(plan.args, timeoutMs).then((result) => {
      job.state = result.error === null ? "succeeded" : "failed";
      job.exit_code = result.code;
      job.output = result.output;
      job.error = result.error;
      job.finished_at = new Date().toISOString();
    });

    return NextResponse.json(
      {
        ok: true,
        job,
        allowed_recipes: ALLOWED_RECIPES,
        recipe_groups: VALIDATED_RECIPE_GROUPS,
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
