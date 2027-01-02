import { z } from "zod";

export const RecipeListItemSchema = z.object({
  name: z.string(),
  file: z.string(),
  path: z.string(),
  model: z.string(),
  description: z.string().default(""),
  runtime: z.string(),
  min_nodes: z.number().int().nonnegative(),
  tp: z.union([z.number(), z.string()]).nullable().optional(),
  gpu_mem: z.union([z.number(), z.string()]).nullable().optional(),
  registry: z.string(),
  builder: z.string().optional(),
});
export type RecipeListItem = z.infer<typeof RecipeListItemSchema>;

export const RecipeListSchema = z.array(RecipeListItemSchema);

const WorkloadMetaSchema = z
  .object({
    cluster_id: z.string().optional(),
    effective_container_image: z.string().optional(),
    hosts: z.array(z.string()).optional(),
    model: z.string().optional(),
    overrides: z.record(z.string(), z.unknown()).default({}),
    port: z.number().int().optional(),
    tensor_parallel: z.union([z.number(), z.string()]).nullable().optional(),
    recipe: z.string().optional(),
    recipe_state: z.record(z.string(), z.unknown()).optional(),
  })
  .loose();

const WorkloadRawSchema = z.object({
  cluster_id: z.string(),
  host: z.string().optional(),
  status: z.string().optional(),
  image: z.string().optional(),
  label: z.string().optional(),
  meta: WorkloadMetaSchema.default(() => ({ overrides: {} })),
});

export const WorkloadSchema = z.preprocess((value) => {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const row = value as Record<string, unknown>;
    if (row.cluster_id === undefined && typeof row.workload_id === "string") {
      return { ...row, cluster_id: row.workload_id };
    }
  }
  return value;
}, WorkloadRawSchema);
export type Workload = z.infer<typeof WorkloadSchema>;

export const ClusterStatusSchema = z.object({
  groups: z.record(z.string(), z.unknown()).default({}),
  solo_entries: z.array(WorkloadSchema).default([]),
  idle_hosts: z.array(z.string()).default([]),
  pending_ops: z.array(z.unknown()).default([]),
  errors: z.record(z.string(), z.unknown()).default({}),
  total_containers: z.number().int().default(0),
  host_count: z.number().int().default(0),
});
export type ClusterStatus = z.infer<typeof ClusterStatusSchema>;

export const RecipeValidateResultSchema = z.object({
  recipe: z.string().optional(),
  valid: z.boolean(),
  issues: z
    .array(
      z.union([
        z.string(),
        z.object({
          message: z.string(),
          path: z.string().optional(),
          severity: z.enum(["error", "warning"]).optional(),
        }),
      ]),
    )
    .default([]),
});
export type RecipeValidateResult = z.infer<typeof RecipeValidateResultSchema>;

export const MonitorTickSchema = z
  .object({
    host: z.string(),
    ts: z.string().optional(),
    cpu_pct: z.number().optional(),
    ram_used_gb: z.number().optional(),
    ram_total_gb: z.number().optional(),
    gpu_pct: z.number().optional(),
    gpu_mem_used_gb: z.number().optional(),
    gpu_mem_total_gb: z.number().optional(),
  })
  .loose();
export type MonitorTick = z.infer<typeof MonitorTickSchema>;

export const ClusterEntrySchema = z.object({
  name: z.string(),
  hosts: z.array(z.string()).default([]),
  description: z.string().optional(),
  is_default: z.boolean().default(false),
});
export type ClusterEntry = z.infer<typeof ClusterEntrySchema>;

export const ValidationIssueSchema = z.object({
  severity: z.enum(["error", "warning"]),
  message: z.string(),
  field: z.string().optional(),
  line: z.number().int().optional(),
  conflictingClusterId: z.string().optional(),
  conflictingRecipe: z.string().optional(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

// GXTD-1090: evaluation lane. `sparkrun recipe validate --json` (v0.4.x)
// returns one issue object per problem WITHOUT a field/path key — only
// severity/code/message plus optional summary/fix/deprecation.
export const EvalIssueSchema = z.object({
  severity: z.enum(["error", "warning", "suggestion"]).default("error"),
  code: z.string().default("unknown"),
  message: z.string(),
  summary: z.string().optional(),
  fix: z.string().optional(),
  deprecation: z.boolean().optional(),
});
export type EvalIssue = z.infer<typeof EvalIssueSchema>;

export const EvalValidationResultSchema = z.object({
  valid: z.boolean(),
  issues: z.array(EvalIssueSchema).default([]),
});
export type EvalValidationResult = z.infer<typeof EvalValidationResultSchema>;

export const EvalCandidateSchema = z.object({
  name: z.string(),
  model: z.string(),
  description: z.string().default(""),
  registry: z.string().default(""),
  min_nodes: z.number().nullable().optional(),
  tp: z.union([z.number(), z.string()]).nullable().optional(),
});
export type EvalCandidate = z.infer<typeof EvalCandidateSchema>;

export const EvalTemplateSchema = z.object({
  name: z.string(),
  model: z.string(),
  surface: z.enum(["tp1", "tp2", "unknown"]),
  starterYaml: z.string(),
  essentials: z.record(z.string(), z.string()).default({}),
  advanced: z.array(z.string()).default([]),
  source: z.object({
    recipe: z.string().nullable().default(null),
    registry: z.string().nullable().default(null),
    ref: z.string().nullable().default(null),
    model: z.string().nullable().default(null),
  }),
});
export type EvalTemplate = z.infer<typeof EvalTemplateSchema>;

export const EvalEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  model: z.string().nullable(),
  description: z.string().nullable(),
  flow: z.enum(["evaluated", "validated"]),
  surface: z.enum(["tp1", "tp2", "unknown"]),
  min_nodes: z.number().nullable(),
  max_nodes: z.number().nullable(),
  preferred_host: z.string().nullable().optional(),
  last_run_success: z.boolean().default(false),
  last_run_at: z.string().nullable(),
  validated_at: z.string().nullable(),
  source_recipe: z.string().nullable(),
  yaml: z.string(),
});
export type EvalEntry = z.infer<typeof EvalEntrySchema>;
