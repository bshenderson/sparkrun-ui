// GXTD-1090/1091: server-side RPC surface for the evaluation lane.
//
// These are the targeted, explicitly-scoped write paths the plan re-enables
// on an otherwise read-only deployment (PLAN.md "Design decisions" §2, and
// the recon corrections in sparks-recon-findings.md authoritative over
// earlier assumptions):
//   - candidates: models/recipes available from non-local registries
//     (everything NOT in the local 'homelab' recipe collection)
//   - template:   starter recipe pre-populated per TP surface
//   - validate:   `sparkrun recipe validate --json` → {valid, issues[]}
//                 (issue shape = {severity, code, message, summary, fix,
//                 deprecation?} — NO field/path; see caps r1)
//   - save:       write provenance-tracked recipe into the local git
//                 collection (metadata.flow = evaluated)
//   - list/read/promote/remove: collection lifecycle
//
// All other lifecycle RPCs (launch/chat/update/stop/recipes.validate/
// recipes.dryRun) stay FORBIDDEN — this module must never widen that
// contract. Filesystem/git access goes through lib/eval-collection.ts only.

import { ORPCError } from "@orpc/server";
import { os } from "@orpc/server";
import { z } from "zod";
import { stringify } from "yaml";
import {
  EvalCandidateSchema,
  EvalEntrySchema,
  EvalIssueSchema,
  EvalTemplateSchema,
  EvalValidationResultSchema,
  RecipeListSchema,
  type EvalCandidate,
  type EvalEntry,
  type EvalTemplate,
  type EvalValidationResult,
} from "@/lib/schemas";
import {
  LOCAL_REGISTRY_NAME,
  isEvalRecipeName,
  listEntries,
  provenanceHeader,
  readEntry,
  removeRecipe,
  resolveCollectionRoot,
  withMetadata,
  writeRecipe,
  type EvalProvenance,
  type EvalRecipeEntry,
  type EvalSurface,
} from "@/lib/eval-collection";
import { runSparkrun, runSparkrunJson } from "@/lib/sparkrun";
import { deleteDraft, writeDraft } from "@/lib/draft";

/** Node/TP placement per TP surface (TP1 = single Spark, TP2 = both Sparks). */
const SURFACE_NODES: Record<EvalSurface, { min: number; max: number; tp: number }> = {
  tp1: { min: 1, max: 1, tp: 1 },
  tp2: { min: 2, max: 2, tp: 2 },
  unknown: { min: 1, max: 1, tp: 1 },
};

/**
 * Essential recipe fields per recon r1 — the minimum a model needs to run.
 * Shared with the b2 Basic form.
 */
export const EVAL_ESSENTIAL_FIELDS = [
  "model",
  "model_revision",
  "runtime",
  "builder",
  "container",
  "min_nodes",
  "max_nodes",
  "defaults.tensor_parallel",
  "defaults.pipeline_parallel",
  "defaults.host",
  "defaults.port",
  "defaults.max_model_len",
] as const;

/** Advanced-form fields per recon r1 (defaults.* knobs + env + build_args). */
export const EVAL_ADVANCED_FIELDS = [
  "defaults.gpu_memory_utilization",
  "defaults.max_num_seqs",
  "defaults.max_num_batched_tokens",
  "defaults.block_size",
  "defaults.num_speculative_tokens",
  "env",
  "build_args",
] as const;

/** Field-level guidance shown in the Basic/Advanced form (b2). */
export const EVAL_FIELD_HINTS: Record<string, string> = {
  model: "HF model ref, e.g. owner/ModelName (required)",
  model_revision: "Pinned git rev/commit for the model (required for reproducibility)",
  runtime: "Runtime stack, e.g. vllm-distributed (recipe_version 2 requires it)",
  builder: "Build path, e.g. eugr (recipe_version 2 requires it)",
  container: "Framework image, digest-pinned if available (required)",
  min_nodes: "Minimum Spark nodes for placement",
  max_nodes: "Maximum Spark nodes for placement (TP1 → 1, TP2 → 2)",
  "defaults.tensor_parallel": "Tensor-parallel size across nodes (TP1 → 1, TP2 → 2)",
  "defaults.pipeline_parallel": "Pipeline-parallel size (usually 1)",
  "defaults.host": "Serve bind host (0.0.0.0)",
  "defaults.port": "Serve port",
  "defaults.max_model_len": "Context window in tokens",
  "defaults.gpu_memory_utilization": "Fraction of VRAM usable by vLLM",
  "defaults.max_num_seqs": "Max concurrent sequences",
  "defaults.max_num_batched_tokens": "Max tokens per prefill batch",
  "defaults.block_size": "KV cache block size",
  "defaults.num_speculative_tokens": "Speculative decoding tokens (0 to disable)",
  env: "Environment overrides, e.g. HF_HUB_OFFLINE, VLLM_* knobs",
  build_args: "eugr build args, e.g. --exp-b12x",
};

export interface EvalSaveProvenanceInput {
  source_model?: string | null;
  source_registry?: string | null;
  source_recipe?: string | null;
  source_model_revision?: string | null;
  source_ref?: string | null;
  saved_at?: string | null;
}

const EvalSaveProvenanceSchema = z
  .object({
    source_model: z.string().nullable().optional(),
    source_registry: z.string().nullable().optional(),
    source_recipe: z.string().nullable().optional(),
    source_model_revision: z.string().nullable().optional(),
    source_ref: z.string().nullable().optional(),
    saved_at: z.string().nullable().optional(),
  })
  .optional();

const NameSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "recipe name must be lowercase letters/digits/._- (<=64 chars)");

function requireName(name: unknown): string {
  if (!isEvalRecipeName(name)) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Invalid recipe name (expected lowercase a-z, 0-9, '.', '_', '-')",
    });
  }
  return name;
}

function requireCollection(): string {
  const root = resolveCollectionRoot();
  if (!root) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: `recipe collection not found (set SPARKRUN_REGISTRY_PATH or place the checkout at ${LOCAL_REGISTRY_NAME})`,
      data: { registry: LOCAL_REGISTRY_NAME },
    });
  }
  return root;
}

/** Map EvalRecipeEntry (filesystem) → EvalEntry (RPC/wire) shape. */
function toEntry(e: EvalRecipeEntry): EvalEntry {
  const m = e.metadata ?? {};
  return EvalEntrySchema.parse({
    name: e.name,
    path: e.path,
    model: e.model,
    description: e.description,
    flow: e.flow,
    surface: e.surface,
    preferred_host: e.preferred_host,
    min_nodes: e.min_nodes,
    max_nodes: e.max_nodes,
    last_run_success: m.last_run_success === true,
    last_run_at: m.last_run_at ?? null,
    validated_at: m.validated_at ?? null,
    source_recipe: m.provenance?.source_recipe ?? null,
    yaml: e.yaml,
  });
}

/**
 * Map `sparkrun recipe validate --json` output (v0.4.x) to the wire shape.
 * Top level: {recipe, valid, failed, fail_on, errors, warnings, suggestions,
 * issues[]}; each issue = {severity, code, message, summary?, fix?,
 * deprecation?} — NO field/path. Keeps only {valid, issues[]}.
 */
export function mapEvalValidation(raw: unknown): EvalValidationResult {
  if (raw === null || typeof raw !== "object" || !("valid" in raw)) {
    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: "sparkrun recipe validate output missing 'valid'",
      data: { raw },
    });
  }
  const doc = raw as Record<string, unknown>;
  const issuesRaw = Array.isArray(doc.issues) ? doc.issues : [];
  const issues = issuesRaw.map((issue) => EvalIssueSchema.parse(issue));
  return EvalValidationResultSchema.parse({
    valid: Boolean(doc.valid),
    issues,
  });
}

export interface EvalStarterInput {
  name: string;
  model?: string | null;
  surface?: EvalSurface;
}

/**
 * Starter recipe YAML with essentials pre-populated per TP surface. The
 * body is a valid YAML doc; trailing `#` lines list what still needs filling
 * in (container/model_revision/command) so a validate round-trip shows real
 * actionable issues instead of a parse error.
 */
export function buildStarterYaml(input: EvalStarterInput): string {
  const surface: EvalSurface = input.surface === "tp2" ? "tp2" : "tp1";
  const nodes = SURFACE_NODES[surface];
  const doc: Record<string, unknown> = {
    recipe_version: "2",
    name: input.name,
  };
  if (input.model) doc.model = input.model;
  // `null` placeholders keep the surface parseable and flagged for fill.
  doc.model_revision = null;
  doc.container = null;
  doc.runtime = "vllm-distributed";
  doc.builder = "eugr";
  doc.min_nodes = nodes.min;
  doc.max_nodes = nodes.max;
  doc.defaults = {
    port: 8000,
    host: "0.0.0.0",
    tensor_parallel: nodes.tp,
    pipeline_parallel: 1,
    max_model_len: 262144,
  };
  const body = stringify(doc, { lineWidth: 0 });
  const todo = [
    "# essentials still required to run:",
    EVAL_ESSENTIAL_FIELDS.map((f) => `#   - ${f}` + (f === "model" && input.model ? " (pre-filled)" : "")).join("\n"),
    "",
    `# advanced (optional): ${EVAL_ADVANCED_FIELDS.join(", ")}`,
  ].join("\n");
  return `${body}\n${todo}\n`;
}

/** Overlay surface-appropriate node/parallelism values onto a recipe doc. */
function applySurface(doc: Record<string, unknown>, surface: EvalSurface): void {
  const nodes = SURFACE_NODES[surface];
  doc.min_nodes = nodes.min;
  doc.max_nodes = nodes.max;
  if (typeof doc.defaults === "object" && doc.defaults !== null) {
    const d = doc.defaults as Record<string, unknown>;
    d.tensor_parallel = surface === "tp2" ? 2 : 1;
    if (d.pipeline_parallel == null) d.pipeline_parallel = 1;
  } else {
    doc.defaults = { port: 8000, host: "0.0.0.0", tensor_parallel: nodes.tp, pipeline_parallel: 1 };
  }
}

/**
 * Build a starter recipe FROM the upstream candidate's real recipe (fetched via
 * `sparkrun recipe show <name> --json`), so container/command/defaults carry
 * genuine values instead of null placeholders. Surface-appropriate node counts
 * and tensor parallelism are overlaid; missing essentials get sane defaults so
 * a validate round-trip yields actionable issues rather than a parse error.
 */
export function buildStarterFromUpstream(
  input: EvalStarterInput & { registry?: string | null },
  upstream: Record<string, unknown>,
): string {
  const surface: EvalSurface = input.surface === "tp2" ? "tp2" : "tp1";
  const doc = structuredClone(upstream) as Record<string, unknown>;
  if (doc.recipe_version == null) doc.recipe_version = "2";
  doc.name = input.name;
  if (input.model) doc.model = input.model;
  if (doc.builder == null) doc.builder = "eugr";
  if (doc.runtime == null) doc.runtime = "vllm-distributed";
  // `null` placeholders keep any still-missing essentials visible to validate.
  if (doc.container == null && !("container" in doc)) doc.container = null;
  applySurface(doc, surface);

  const body = stringify(doc, { lineWidth: 0 });
  const filledModel = Boolean(input.model || upstream.model);
  const todo = [
    "# essentials still required to run:",
    EVAL_ESSENTIAL_FIELDS.map((f) => `#   - ${f}` + (f === "model" && filledModel ? " (pre-filled)" : "")).join("\n"),
    "",
    `# advanced (optional): ${EVAL_ADVANCED_FIELDS.join(", ")}`,
  ].join("\n");
  return `${body}\n${todo}\n`;
}

export interface EvalTemplateSource {
  recipe: string | null;
  registry: string | null;
  ref: string | null;
  model: string | null;
}

export interface EvalCandidateInfo {
  name: string;
  model: string;
  description: string;
  registry: string;
  min_nodes: number | null;
  tp: number | string | null;
}

function splitRegistryName(fullName: string): { registry: string; bare: string } {
  if (fullName.startsWith("@")) {
    const slash = fullName.indexOf("/");
    if (slash > 0) return { registry: fullName.slice(1, slash), bare: fullName.slice(slash + 1) };
  }
  return { registry: "", bare: fullName };
}

// ---------------------------------------------------------------------------
// RPC procedures
// ---------------------------------------------------------------------------

/**
 * Candidate models to evaluate: every recipe visible from non-local
 * registries. Candidates from the local `homelab` registry (already
 * installed) are excluded. Deduped by full recipe name.
 */
export const candidates = os
  .input(z.object({ registry: z.string().optional() }).optional())
  .output(z.array(EvalCandidateSchema))
  .handler(async ({ input }) => {
    const args = ["recipe", "list", "--all", "--json"];
    if (input?.registry) args.push("--registry", input.registry);
    const recipes = RecipeListSchema.parse(await runSparkrunJson<unknown>(args));
    const out: EvalCandidate[] = [];
    const seen = new Set<string>();
    for (const r of recipes) {
      if (r.registry === LOCAL_REGISTRY_NAME) continue;
      if (seen.has(r.name)) continue;
      seen.add(r.name);
      out.push({
        name: splitRegistryName(r.name).bare,
        model: r.model,
        description: r.description ?? "",
        registry: r.registry,
        min_nodes: r.min_nodes ?? null,
        tp: r.tp ?? null,
      });
    }
    return out;
  });

/**
 * Starter template for a candidate model. Surface: 'tp1' (single Spark,
 * e.g. jabber2) or 'tp2' (both Sparks). Returns essentials pre-populated
 * per surfaceFor, the available advanced params, the starter YAML body, and
 * a source-ref block for provenance.
 */
export const template = os
  .input(
    z.object({
      name: z.string().min(1),
      model: z.string().optional(),
      registry: z.string().optional(),
      surface: z.enum(["tp1", "tp2"]).optional(),
    }),
  )
  .output(EvalTemplateSchema)
  .handler(async ({ input }) => {
    const surface: EvalTemplate["surface"] = input.surface ?? "tp1";
    // GXTD-1094 — populate the draft from the upstream recipe's real content so
    // it is viable/runnable instead of null placeholders (which fail validation).
    // `sparkrun recipe show <@reg/name> --json` returns container/model/defaults;
    // fall back to a bare skeleton when the upstream recipe can't be resolved.
    const ref = input.registry ? `@${input.registry}/${input.name}` : input.name;
    let starter = buildStarterYaml({ name: input.name, model: input.model ?? null, surface });
    try {
      const raw = await runSparkrunJson(["recipe", "show", ref, "--json"]);
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        starter = buildStarterFromUpstream(
          { name: input.name, model: input.model ?? null, surface },
          raw as Record<string, unknown>,
        );
      }
    } catch {
      // Upstream not resolvable (registry not cloned / no network) — keep skeleton.
    }
    const source: EvalTemplateSource = {
      recipe: ref,
      registry: input.registry ?? null,
      ref: null,
      model: input.model ?? null,
    };
    const essentials: Record<string, string> = {};
    for (const field of EVAL_ESSENTIAL_FIELDS) essentials[field] = EVAL_FIELD_HINTS[field] ?? "";
    return {
      name: input.name,
      model: input.model ?? "",
      surface,
      starterYaml: starter,
      essentials,
      advanced: [...EVAL_ADVANCED_FIELDS],
      source,
    };
  });

/**
 * Validate a draft recipe. Writes the YAML to a scratch draft and runs
 * `sparkrun recipe validate --json <path>`. The CLI exits 1 on a broken
 * recipe (error findings), but the JSON result is still on stdout — so we
 * use runSparkrun (raw code/stdout) rather than runSparkrunJson (which
 * throws on non-zero exit).
 */
export const validate = os
  .input(z.object({ yaml: z.string().min(1) }))
  .output(EvalValidationResultSchema)
  .handler(async ({ input }) => {
    const draftId = `eval-${Date.now()}`;
    const draftPath = await writeDraft(draftId, input.yaml);
    try {
      const r = await runSparkrun(["recipe", "validate", "--json", draftPath], {
        timeoutMs: 120_000,
      });
      let raw: unknown;
      try {
        raw = JSON.parse(r.stdout);
      } catch {
        throw new ORPCError("INTERNAL_SERVER_ERROR", {
          message: "sparkrun recipe validate returned non-JSON output",
          data: { code: r.code, stdout: r.stdout.slice(0, 2000), stderr: r.stderr.trim() },
        });
      }
      return mapEvalValidation(raw);
    } finally {
      await deleteDraft(draftId);
    }
  });

/**
 * Save a recipe into the local git collection with provenance. flow is
 * forced to 'evaluated' (a freshly saved recipe is NOT yet validated);
 * the provenance block is recorded in metadata AND as a `# provenance:`
 * header comment above the YAML body.
 */
export const save = os
  .input(
    z.object({
      name: NameSchema,
      yaml: z.string().min(1),
      provenance: EvalSaveProvenanceSchema,
    }),
  )
  .output(
    z.object({
      path: z.string(),
      ref: z.string().nullable(),
      committed: z.boolean(),
      entry: EvalEntrySchema,
    }),
  )
  .handler(async ({ input }) => {
    const name = requireName(input.name);
    const root = requireCollection();
    const prov: EvalProvenance = {
      source_model: input.provenance?.source_model ?? null,
      source_registry: input.provenance?.source_registry ?? null,
      source_recipe: input.provenance?.source_recipe ?? null,
      source_model_revision: input.provenance?.source_model_revision ?? null,
      source_ref: input.provenance?.source_ref ?? null,
      saved_at: input.provenance?.saved_at ?? new Date().toISOString(),
    };
    const text =
      provenanceHeader(prov) +
      withMetadata(input.yaml, { flow: "evaluated", provenance: prov });
    const res = await writeRecipe(root, name, text, `eval: save ${name} (GXTD-1090)`);
    const entry = await readEntry(root, name);
    if (!entry) {
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: `writeRecipe wrote but readEntry could not read back ${name}`,
        data: { path: res.path },
      });
    }
    return {
      path: res.path,
      ref: res.ref,
      committed: res.committed,
      entry: toEntry(entry),
    };
  });

/** List all evaluated/validated recipes in the local collection. */
export const list = os
  .input(z.object({}).optional())
  .output(z.array(EvalEntrySchema))
  .handler(async () => {
    const root = requireCollection();
    const entries = await listEntries(root);
    return entries.map(toEntry);
  });

/** Read a single recipe entry (metadata + YAML body). */
export const read = os
  .input(z.object({ name: NameSchema }))
  .output(EvalEntrySchema)
  .handler(async ({ input }) => {
    const name = requireName(input.name);
    const root = requireCollection();
    const entry = await readEntry(root, name);
    if (!entry) {
      throw new ORPCError("NOT_FOUND", { message: `eval recipe ${name} not found` });
    }
    return toEntry(entry);
  });

/**
 * Promote a recipe: evaluated → validated. Requires a successful run
 * (last_run_success === true recorded by the admin/sparky path after a
 * start completes). Sets validated_at and persists the new metadata.
 */
export const promote = os
  .input(z.object({ name: NameSchema }))
  .output(
    z.object({
      entry: EvalEntrySchema,
      ref: z.string().nullable(),
      committed: z.boolean(),
    }),
  )
  .handler(async ({ input }) => {
    const name = requireName(input.name);
    const root = requireCollection();
    const entry = await readEntry(root, name);
    if (!entry) {
      throw new ORPCError("NOT_FOUND", { message: `eval recipe ${name} not found` });
    }
    if (entry.flow === "validated") {
      throw new ORPCError("CONFLICT", {
        message: `eval recipe ${name} is already validated`,
      });
    }
    if (entry.metadata.last_run_success !== true) {
      throw new ORPCError("FORBIDDEN", {
        message: `cannot promote ${name}: requires a successful run (last_run_success must be true)`,
      });
    }
    const text = withMetadata(entry.yaml, {
      flow: "validated",
      validatedAt: new Date().toISOString(),
    });
    const res = await writeRecipe(root, name, text, `eval: promote ${name} (GXTD-1091)`);
    const updated = await readEntry(root, name);
    if (!updated) {
      throw new ORPCError("INTERNAL_SERVER_ERROR", {
        message: `writeRecipe wrote but readEntry could not read back ${name}`,
        data: { path: res.path },
      });
    }
    return {
      entry: toEntry(updated),
      ref: res.ref,
      committed: res.committed,
    };
  });

/**
 * Remove a recipe from the collection. evaluated-only: validated recipes
 * must stay (promoted assets are referenced by the Validated subpanel and
 * controlled by the operator's own recipe workflow).
 */
export const remove = os
  .input(z.object({ name: NameSchema }))
  .output(
    z.object({
      removed: z.literal(true),
      ref: z.string().nullable(),
      committed: z.boolean(),
    }),
  )
  .handler(async ({ input }) => {
    const name = requireName(input.name);
    const root = requireCollection();
    const entry = await readEntry(root, name);
    if (!entry) {
      throw new ORPCError("NOT_FOUND", { message: `eval recipe ${name} not found` });
    }
    if (entry.flow === "validated") {
      throw new ORPCError("FORBIDDEN", {
        message: `cannot remove validated recipe ${name}; only evaluated recipes can be removed here`,
      });
    }
    const res = await removeRecipe(root, name, `eval: remove ${name} (GXTD-1091)`);
    return { removed: true, ref: res.ref, committed: res.committed };
  });
