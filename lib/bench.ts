/**
 * GXTD-1092 — benchmark launch argument builders + SparkDash arena-mode presets.
 *
 * `sparkrun benchmark performance|tools <recipe>` is launched with the target,
 * tensor parallelism and optional profile/framework flags plus `-b key=value`
 * overrides. llama-benchy (performance) and tool-eval-bench/SparkDash (tools)
 * are FRAMEWORKS / subcommand types — NOT registered benchmark-profile names
 * (the registry has none), which is why treating them as `--profile` values
 * surfaced a "Not Found" error. The SparkDash Simple/Regular/Hard modes below
 * are documented r3-validated defaults, overridable via baseArgs.
 */

export interface BenchLaunchBody {
  recipeName?: string | null;
  benchmarkType?: "performance" | "tools";
  cluster?: string | null;
  hosts?: string[] | null;
  tp?: number | null;
  profile?: string | null;
  framework?: string | null;
  baseArgs?: string[] | null;
  servedModelName?: string | null;
  skipRun?: boolean;
  port?: number | null;
}

export interface SparkDashMode {
  id: "simple" | "regular" | "hard";
  label: string;
  baseArgs: string[];
}

/** r3-validated defaults for the three SparkDash arena modes (tools benchmark). */
export const SPARKDASH_MODES: SparkDashMode[] = [
  {
    id: "simple",
    label: "Simple",
    baseArgs: ["trials=2", "parallel=1", "seed=973", "timeout=60", "max_turns=8", "temperature=0.6", "top_p=0.95"],
  },
  {
    id: "regular",
    label: "Regular",
    baseArgs: ["trials=4", "parallel=2", "seed=973", "timeout=90", "max_turns=10", "temperature=0.6", "top_p=0.95"],
  },
  {
    id: "hard",
    label: "Hard (hardmode)",
    baseArgs: [
      "trials=8",
      "parallel=4",
      "seed=973",
      "timeout=120",
      "max_turns=12",
      "temperature=0.6",
      "top_p=0.95",
      "hardmode_only=true",
    ],
  },
];

function targetArgs(i: BenchLaunchBody): string[] {
  const out: string[] = [];
  if (i.cluster) out.push("--cluster", i.cluster);
  else if (i.hosts?.length) out.push("--hosts", i.hosts.join(","));
  return out;
}

function commonTail(i: BenchLaunchBody, args: string[]): void {
  if (i.tp != null && !Number.isNaN(Number(i.tp))) args.push("--tp", String(i.tp));
  if (i.profile) args.push("--profile", i.profile);
  for (const b of i.baseArgs ?? []) if (b.trim()) args.push("-b", b.trim());
  if (i.skipRun) args.push("--skip-run");
  if (i.port != null && !Number.isNaN(Number(i.port))) args.push("--port", String(i.port));
}

export function buildPerformanceArgs(i: BenchLaunchBody): string[] {
  const args = ["benchmark", "performance", i.recipeName as string, ...targetArgs(i)];
  if (i.framework) args.push("--framework", i.framework);
  if (i.servedModelName) args.push("--served-model-name", i.servedModelName);
  commonTail(i, args);
  return args;
}

export function buildToolsArgs(i: BenchLaunchBody): string[] {
  const args = ["benchmark", "tools", i.recipeName as string, ...targetArgs(i)];
  // tool-eval-bench is the tools/SparkDash framework unless explicitly overridden.
  args.push("--framework", i.framework ?? "tool-eval-bench");
  commonTail(i, args);
  return args;
}

/** Dispatcher used by the admin route: builds argv for the requested benchmark type. */
export function buildBenchArgs(body: BenchLaunchBody): string[] {
  if (!body.recipeName) throw new Error("recipeName is required");
  const name = body.recipeName.trim();
  const i: BenchLaunchBody = { ...body, recipeName: name };
  return body.benchmarkType === "performance" ? buildPerformanceArgs(i) : buildToolsArgs(i);
}
