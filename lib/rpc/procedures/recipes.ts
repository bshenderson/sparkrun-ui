import { readFile } from "node:fs/promises";
import { os, ORPCError } from "@orpc/server";
import { z } from "zod";
import { parseDocument } from "yaml";
import {
  RecipeListSchema,
  RecipeValidateResultSchema,
  ValidationIssueSchema,
  type RecipeListItem,
  type ValidationIssue,
} from "@/lib/schemas";
import { runSparkrun, runSparkrunJson } from "@/lib/sparkrun";
import { readOnlyForbidden } from "@/lib/readonly";
import { writeDraft } from "@/lib/draft";
import { probePortsParallel } from "@/lib/portCheck";
import { resolveTargetHosts } from "./helpers";

export const list = os
  .input(z.object({ all: z.boolean().default(true) }).optional())
  .output(RecipeListSchema)
  .handler(async ({ input }) => {
    const args = ["list", "--json"];
    if (input?.all !== false) args.push("--all");
    const raw = await runSparkrunJson<unknown>(args);
    return RecipeListSchema.parse(raw);
  });

export const readYaml = os
  .input(z.object({ name: z.string().min(1) }))
  .output(z.object({ yaml: z.string(), path: z.string(), recipe: z.string() }))
  .handler(async ({ input }) => {
    const recipes = (await runSparkrunJson<unknown>([
      "list",
      "--all",
      "--json",
    ])) as RecipeListItem[];
    const found = recipes.find((r) => r.name === input.name);
    if (!found) {
      throw new ORPCError("NOT_FOUND", { message: `Recipe ${input.name} not found` });
    }
    const yaml = await readFile(found.path, "utf8");
    return { yaml, path: found.path, recipe: found.name };
  });

export const show = os
  .input(z.object({ name: z.string().min(1) }))
  .output(z.object({ text: z.string() }))
  .handler(async ({ input }) => {
    const r = await runSparkrun(["recipe", "show", input.name]);
    if (r.code === 0) return { text: r.stdout };

    // Running workloads may record an absolute recipe path; the CLI show
    // command resolves registered names only, so read the file directly.
    if (input.name.startsWith("/")) {
      const candidates = [input.name];
      if (input.name.startsWith("/home/barry/.config/sparkrun/")) {
        candidates.push(
          "/home/app/.config/sparkrun/" +
            input.name.slice("/home/barry/.config/sparkrun/".length),
        );
      }
      for (const candidate of candidates) {
        try {
          return { text: await readFile(candidate, "utf8") };
        } catch {
          // Fall through to the registered-recipe lookup and original error.
        }
      }
    }

    try {
      const recipes = (await runSparkrunJson<unknown>([
        "list",
        "--all",
        "--json",
      ])) as RecipeListItem[];
      const found =
        recipes.find((recipe) => recipe.name === input.name) ??
        recipes.find((recipe) => recipe.file === input.name) ??
        recipes.find((recipe) => recipe.path === input.name);
      if (found) {
        return { text: await readFile(found.path, "utf8") };
      }
    } catch {
      // Preserve the original CLI failure below.
    }

    throw new ORPCError("INTERNAL_SERVER_ERROR", {
      message: `sparkrun recipe show failed`,
      data: { stderr: r.stderr.trim() },
    });
  });

const numericFields = [
  "model_weights_gb",
  "kv_cache_total_gb",
  "total_per_gpu_gb",
  "max_model_len",
  "tensor_parallel",
  "model_params",
  "num_layers",
  "num_kv_heads",
  "head_dim",
  "gpu_memory_utilization",
  "usable_gpu_memory_gb",
  "available_kv_gb",
  "max_context_tokens",
  "context_multiplier",
];

function coerceNumbers(obj: unknown): unknown {
  if (obj == null || typeof obj !== "object") return obj;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (v == null) continue;
    if (typeof v === "string" && numericFields.includes(k)) {
      const n = Number(v);
      out[k] = Number.isFinite(n) ? n : v;
    } else {
      out[k] = v;
    }
  }
  return out;
}

const VramSchema = z.object({
  recipe: z.string(),
  model: z.string(),
  runtime: z.string(),
  model_weights_gb: z.number().optional(),
  kv_cache_total_gb: z.number().optional(),
  total_per_gpu_gb: z.number().optional(),
  max_model_len: z.number().optional(),
  tensor_parallel: z.number().optional(),
  model_params: z.number().optional(),
  model_dtype: z.string().optional(),
  kv_dtype: z.string().optional(),
  num_layers: z.number().optional(),
  num_kv_heads: z.number().optional(),
  head_dim: z.number().optional(),
  gpu_memory_utilization: z.number().optional(),
  usable_gpu_memory_gb: z.number().optional(),
  available_kv_gb: z.number().optional(),
  max_context_tokens: z.number().optional(),
  context_multiplier: z.number().optional(),
  fits_dgx_spark: z.boolean().optional(),
  warnings: z.array(z.string()).default([]),
});

/** Parse sparkrun `recipe vram --json` output, coercing string-typed numbers. */
export function parseRecipeVramJson(raw: unknown) {
  return VramSchema.parse(coerceNumbers(raw));
}

export const info = os
  .input(z.object({ name: z.string().min(1), tp: z.number().int().min(1).optional() }))
  .output(
    z.object({
      name: z.string(),
      description: z.string(),
      registry: z.string(),
      vram: VramSchema.nullable(),
      vramError: z.string().nullable(),
    }),
  )
  .handler(async ({ input }) => {
    const recipes = (await runSparkrunJson<unknown>([
      "list",
      "--all",
      "--json",
    ])) as RecipeListItem[];
    const found = recipes.find((r) => r.name === input.name);
    const description = found?.description ?? "";
    const registry = found?.registry ?? "";

    const args = ["recipe", "vram", input.name, "--json"];
    if (input.tp) args.push("--tp", String(input.tp));
    const r = await runSparkrun(args);
    if (r.code !== 0) {
      return {
        name: input.name,
        description,
        registry,
        vram: null,
        vramError: r.stderr.trim() || "vram failed",
      };
    }
    try {
      const raw = JSON.parse(r.stdout);
      const vram = parseRecipeVramJson(raw);
      return { name: input.name, description, registry, vram, vramError: null };
    } catch {
      return {
        name: input.name,
        description,
        registry,
        vram: null,
        vramError: "could not parse vram output",
      };
    }
  });

export const validate = os
  .input(
    z.object({
      yaml: z.string(),
      draftId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
      hosts: z.array(z.string()).optional(),
      cluster: z.string().optional(),
    }),
  )
  .output(z.object({ valid: z.boolean(), issues: z.array(ValidationIssueSchema) }))
  .handler(async () => {
    readOnlyForbidden();
  });

export const dryRun = os
  .input(
    z.object({
      yaml: z.string(),
      draftId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
      hosts: z.array(z.string()).optional(),
      cluster: z.string().optional(),
      tp: z.number().int().min(1).optional(),
    }),
  )
  .output(z.object({ ok: z.boolean(), stdout: z.string(), stderr: z.string() }))
  .handler(async () => {
    readOnlyForbidden();
  });
