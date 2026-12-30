import { readDraftMeta } from "./draft";
import type { RecipeListItem, Workload } from "./schemas";
import { workloadHostLabel, workloadTensorParallel } from "./workloadTitle";

export const DRAFT_RECIPE_PATH_RE = /sparkrun-ui-drafts\/(.+)\.yaml$/;

export type DraftMetaReader = (draftId: string) => Promise<Record<string, string> | null>;

export function getRecipeStateRawName(recipeState: unknown): string | undefined {
  const rawName = (
    (recipeState as Record<string, unknown> | undefined)?._raw as
      | Record<string, unknown>
      | undefined
  )?.name;
  return typeof rawName === "string" ? rawName : undefined;
}

export function extractDraftId(recipePath: string): string | null {
  return recipePath.match(DRAFT_RECIPE_PATH_RE)?.[1] ?? null;
}

export function resolveRunningRecipeNameByPath(
  recipePath: string,
  recipes: RecipeListItem[],
): string | null {
  return recipes.find((r) => r.path === recipePath)?.name ?? null;
}

export function resolveRunningRecipeNameByFile(
  file: string,
  recipes: RecipeListItem[],
): string | null {
  return recipes.find((r) => r.file === file)?.name ?? null;
}

export function resolveRunningRecipeNameByModel(
  workload: Workload,
  recipes: RecipeListItem[],
): string | null {
  const model = workload.meta.model?.trim();
  if (!model) return null;
  const tp = workloadTensorParallel(workload);
  const byModel = recipes.filter((recipe) => recipe.model === model);
  if (byModel.length === 0) return null;
  const tpMatches = byModel.filter(
    (recipe) =>
      recipe.tp === null ||
      recipe.tp === undefined ||
      recipe.tp === "" ||
      (tp !== undefined && String(recipe.tp) === String(tp)),
  );
  const candidates = tpMatches.length > 0 ? tpMatches : byModel;
  const hosts = workloadHostLabel(workload)?.split("+").filter(Boolean) ?? [];
  for (const host of hosts) {
    const hostSpecific = candidates.find(
      (recipe) =>
        recipe.name.includes(`-${host}`) || recipe.file.endsWith(`-${host}`),
    );
    if (hostSpecific) return hostSpecific.name;
  }
  const shared = candidates.find(
    (recipe) => recipe.name.includes("shared") || recipe.file.includes("shared"),
  );
  if (shared) return shared.name;
  return candidates[0]?.name ?? null;
}

export async function resolveRunningRecipeName(
  workload: Workload,
  recipes: RecipeListItem[],
  readMeta: DraftMetaReader = readDraftMeta,
): Promise<string | null> {
  const recipePath = workload.meta?.recipe;
  if (recipePath) {
    const byPath = resolveRunningRecipeNameByPath(recipePath, recipes);
    if (byPath) return byPath;

    const draftId = extractDraftId(recipePath);
    if (draftId) {
      const meta = await readMeta(draftId);
      if (meta?.recipeName) return meta.recipeName;
    }

    const rawName = getRecipeStateRawName(workload.meta?.recipe_state);
    if (rawName) {
      const byFile = resolveRunningRecipeNameByFile(rawName, recipes);
      if (byFile) return byFile;
    }
  }

  return resolveRunningRecipeNameByModel(workload, recipes);
}

export async function collectRunningRecipeNames(
  soloEntries: Workload[],
  recipes: RecipeListItem[],
  readMeta: DraftMetaReader = readDraftMeta,
): Promise<string[]> {
  const runningRecipes: string[] = [];
  for (const w of soloEntries) {
    const name = await resolveRunningRecipeName(w, recipes, readMeta);
    if (name) runningRecipes.push(name);
  }
  return runningRecipes;
}

export type RunningRecipeDisplay = {
  /** Registered recipe name when resolvable — gives the card a link target. */
  registeredName?: string;
  /** Always-set label suitable for showing in the UI. */
  label: string;
};

/**
 * Resolve a display label for a running workload's recipe. Returns the
 * registered name when we can map back to the recipe catalog; otherwise
 * falls back to the raw recipe state name or the recipe file basename so the
 * card never goes blank.
 */
export async function resolveRunningRecipeDisplay(
  workload: Workload,
  recipes: RecipeListItem[],
  readMeta: DraftMetaReader = readDraftMeta,
): Promise<RunningRecipeDisplay | null> {
  const registered = await resolveRunningRecipeName(workload, recipes, readMeta);
  if (registered) return { registeredName: registered, label: registered };

  const rawName = getRecipeStateRawName(workload.meta?.recipe_state);
  if (rawName) return { label: rawName };

  const recipePath = workload.meta?.recipe;
  if (recipePath) {
    const basename = recipePath
      .split("/")
      .pop()
      ?.replace(/\.ya?ml$/, "");
    if (basename) return { label: basename };
  }

  return null;
}
