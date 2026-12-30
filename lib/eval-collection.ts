// GXTD-1090/GXTD-1091: evaluation-lane recipe collection I/O.
//
// The eval recipe collection is the maintainer's local git checkout
// (SPARKRUN_REGISTRY_PATH, else the chatter host path below). This module is
// the ONLY place that touches the filesystem/git for the eval lane. It is
// deliberately separate from lib/readonly.ts: reading the local collection is
// part of the evaluation surface, while arbitrary SparkRun CLI mutating
// commands stay blocked by the sparkrun-readonly wrapper.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parse, stringify } from "yaml";

export const LOCAL_REGISTRY_NAME = "homelab";

/** TP surface of a homelab-built recipe (sparks subset convention). */
export type EvalSurface = "tp1" | "tp2" | "unknown";
/** Lifecycle flow inside the collection: evaluated → validated (promoted). */
export type EvalFlow = "evaluated" | "validated";

export interface EvalProvenance {
  source_model?: string | null;
  source_recipe?: string | null;
  source_registry?: string | null;
  source_model_revision?: string | null;
  /** Git ref/commit of the source registry, or null when unknown. */
  source_ref?: string | null;
  created_at?: string | null;
  saved_at?: string | null;
}

export interface EvalMetadata {
  flow?: EvalFlow;
  provenance?: EvalProvenance | null;
  last_run_success?: boolean;
  last_run_at?: string | null;
  validated_at?: string | null;
  preferred_host?: string | null;
}

export interface EvalRecipeEntry {
  name: string;
  model: string | null;
  description: string | null;
  flow: EvalFlow;
  surface: EvalSurface;
  preferred_host: string | null;
  min_nodes: number | null;
  max_nodes: number | null;
  metadata: EvalMetadata;
  /** Absolute path of the recipe file inside the collection. */
  path: string;
  yaml: string;
}

const DEFAULT_RECIPE_COLLECTION = "/usr/local/share/git/repos/sparkrun-recipes";

export function isEvalRecipeName(name: unknown): name is string {
  return typeof name === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(name);
}

/**
 * Collection root: SPARKRUN_REGISTRY_PATH (container) first, then the
 * chatter host path. `root` params on the writers below override this for
 * tests. Returns null when neither exists so callers can surface a clean
 * "collection not found" error.
 */
export function resolveCollectionRoot(override?: string): string | null {
  const candidates = [
    ...(override ? [override] : []),
    process.env.SPARKRUN_REGISTRY_PATH,
    DEFAULT_RECIPE_COLLECTION,
  ].filter((v): v is string => typeof v === "string" && v.length > 0);
  for (const candidate of new Set(candidates)) {
    if (existsSync(candidate)) return resolve(candidate);
  }
  return null;
}

/** TP surface for a node range. TP2 = both sparks; TP1 = a single spark. */
export function surfaceFor(
  minNodes: unknown,
  maxNodes: unknown,
): EvalSurface {
  const min = typeof minNodes === "number" ? minNodes : Number(minNodes);
  const max = typeof maxNodes === "number" ? maxNodes : Number(maxNodes);
  if (Number.isFinite(max) && max >= 2) return "tp2";
  if (Number.isFinite(min) && min >= 1 && Number.isFinite(max) && max <= 1)
    return "tp1";
  if (Number.isFinite(min) && min >= 2) return "tp2";
  return "unknown";
}

function git(
  root: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const child = spawn("git", ["-C", root, ...args], { stdio: "pipe" });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
        resolvePromise({ code: -1, stdout, stderr: "git timeout" });
      }
    }, 10_000);
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ code: -1, stdout, stderr: String(err) });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function isGitRepo(root: string): Promise<boolean> {
  if (!existsSync(join(root, ".git"))) return false;
  const out = await git(root, ["rev-parse", "--is-inside-work-tree"]);
  return out.code === 0 && out.stdout.trim() === "true";
}

/** Atomic file write: temp file in the same dir, then rename(2). */
export async function atomicWriteFile(
  destPath: string,
  content: string,
  prefix?: string,
): Promise<void> {
  const dir = resolve(destPath, "..");
  await mkdir(dir, { recursive: true });
  const base = basename(destPath);
  const tmp = join(dir, `.${prefix ?? base}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmp, content, "utf8");
  await rename(tmp, destPath);
}

function readYamlDoc(text: string): Record<string, unknown> | null {
  try {
    const doc = parse(text);
    return doc && typeof doc === "object" ? (doc as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Merge eval metadata into the YAML text. Existing top-level `metadata` wins
 * for everything not explicitly overridden (so a re-save after promotion does
 * not reset flow=validated back to evaluated).
 */
export function withMetadata(
  yamlText: string,
  patch: {
    flow?: EvalFlow;
    provenance?: EvalProvenance;
    lastRunSuccess?: boolean;
    lastRunAt?: string | null;
    validatedAt?: string | null;
  },
): string {
  const doc = readYamlDoc(yamlText) ?? {};
  const existing = (doc.metadata ?? {}) as EvalMetadata;
  const merged: Record<string, unknown> = {
    // Ordered shape: flow first, then provenance, then run history.
    flow: patch.flow ?? existing.flow ?? "evaluated",
    provenance: {
      ...(existing.provenance ?? {}),
      ...(patch.provenance ?? {}),
    },
  };
  if (existing.last_run_success !== undefined)
    merged.last_run_success =
      typeof patch.lastRunSuccess === "boolean" ? patch.lastRunSuccess : existing.last_run_success;
  if (patch.lastRunAt !== undefined || existing.last_run_at !== undefined)
    merged.last_run_at = patch.lastRunAt !== undefined ? patch.lastRunAt : existing.last_run_at;
  if (patch.validatedAt !== undefined || existing.validated_at !== undefined)
    merged.validated_at = patch.validatedAt !== undefined ? patch.validatedAt : existing.validated_at;
  const next: Record<string, unknown> = { ...doc, metadata: merged };
  return stringify(next, { lineWidth: 0 });
}

/** Human-readable provenance header comment written above the YAML body. */
export function provenanceHeader(p: EvalProvenance | undefined | null): string {
  if (!p) return "";
  const parts: string[] = [];
  if (p.source_recipe) parts.push(p.source_recipe);
  if (p.source_model) parts.push(`model=${p.source_model}`);
  if (p.source_model_revision)
    parts.push(`revision=${p.source_model_revision}`);
  if (p.source_ref) parts.push(`source_ref=${p.source_ref}`);
  if (p.source_registry && p.source_registry !== LOCAL_REGISTRY_NAME)
    parts.push(`registry=${p.source_registry}`);
  if (parts.length === 0) return "";
  return `# provenance: ${parts.join(" ")}\n`;
}

async function commitIfGit(
  root: string,
  relativePath: string,
  message: string,
): Promise<string | null> {
  if (!(await isGitRepo(root))) return null;
  await git(root, ["add", "--", relativePath]);
  const status = await git(root, ["status", "--porcelain", "--", relativePath]);
  if (status.code !== 0 || status.stdout.trim() === "") return null; // nothing staged
  const commit = await git(root, ["commit", "--", relativePath, "-m", message]);
  if (commit.code !== 0) return null;
  const head = await git(root, ["rev-parse", "--short", "HEAD"]);
  return head.code === 0 ? head.stdout.trim() : null;
}

export interface WriteRecipeResult {
  path: string;
  ref: string | null;
  committed: boolean;
}

export async function writeRecipe(
  root: string,
  name: string,
  yamlText: string,
  commitMessage: string,
): Promise<WriteRecipeResult> {
  const path = join(root, `${name}.yaml`);
  await atomicWriteFile(path, yamlText, "eval-save");
  const ref = await commitIfGit(root, `${name}.yaml`, commitMessage);
  return { path, ref, committed: ref !== null };
}

export async function removeRecipe(
  root: string,
  name: string,
  commitMessage: string,
): Promise<{ ref: string | null; committed: boolean }> {
  await rm(join(root, `${name}.yaml`), { force: true });
  const ref = await commitIfGit(root, `${name}.yaml`, commitMessage);
  return { ref: ref ?? null, committed: ref !== null };
}

export async function readEntry(
  root: string,
  name: string,
): Promise<EvalRecipeEntry | null> {
  const path = join(root, `${name}.yaml`);
  if (!existsSync(path)) return null;
  const text = await readFile(path, "utf8");
  return entryFromFile(root, name, text, path);
}

export async function listEntries(
  root: string,
): Promise<EvalRecipeEntry[]> {
  const names = await readdir(root);
  const entries: EvalRecipeEntry[] = [];
  for (const file of names.filter(
    (n) => n.endsWith(".yaml") && !n.startsWith(".") && !n.startsWith("~"),
  ).sort()) {
    const name = file.slice(0, -".yaml".length);
    const entry = await readEntry(root, name);
    if (entry) entries.push(entry);
  }
  return entries;
}

function entryFromFile(
  root: string,
  name: string,
  text: string,
  path: string,
): EvalRecipeEntry | null {
  const doc = readYamlDoc(text);
  const metadata = (doc?.metadata ?? {}) as EvalMetadata;
  const min = toFiniteNumber(doc?.min_nodes);
  const max = toFiniteNumber(doc?.max_nodes);
  return {
    name: doc && typeof doc.name === "string" ? doc.name : name,
    model: doc && typeof doc.model === "string" ? doc.model : null,
    description:
      doc && typeof doc.description === "string" ? doc.description : null,
    flow: metadata.flow === "validated" ? "validated" : metadata.flow === "evaluated" ? "evaluated" : "validated",
    surface: surfaceFor(min ?? doc?.desired_min_nodes, max ?? doc?.desired_max_nodes),
    preferred_host: typeof metadata.preferred_host === "string" ? metadata.preferred_host : null,
    min_nodes: min ?? toFiniteNumber(doc?.desired_min_nodes),
    max_nodes: max ?? toFiniteNumber(doc?.desired_max_nodes),
    metadata,
    path,
    yaml: text,
  };
}

function toFiniteNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Record last-run state for an eval recipe. Called from the sparky admin
 * route after a job completes (success only flips it true; failure keeps the
 * prior value so a stale run cannot unlock Promote after an older failure).
 */
export async function markEvalRun(
  rootOverride: string | undefined,
  name: string,
  success: boolean,
): Promise<boolean> {
  const root = resolveCollectionRoot(rootOverride);
  if (!root) return false;
  const entry = await readEntry(root, name);
  if (!entry) return false;
  await writeRecipe(
    root,
    name,
    withMetadata(entry.yaml, {
      lastRunSuccess: success,
      lastRunAt: new Date().toISOString(),
    }),
    `eval: run state ${name} ${success ? "ok" : "failed"} (GXTD-1091)`,
  );
  return true;
}
