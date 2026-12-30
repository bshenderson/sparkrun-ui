import { serverClient } from "@/lib/rpc/server";
import { collectRunningRecipeNames } from "@/lib/runningRecipes";
import { RecipesBrowser } from "@/app/components/recipes/RecipesBrowser";
import { EvalCandidatesSection } from "@/app/components/recipes/EvalCandidatesSection";

export const dynamic = "force-dynamic";

export default async function RecipesPage() {
  const [recipes, status, candidates] = await Promise.all([
    serverClient.recipes.list({ all: true }),
    serverClient.status.get().catch(() => null),
    serverClient.eval.candidates().catch((err) => {
      console.error("eval candidates failed:", err);
      return [];
    }),
  ]);
  const runningRecipes = status ? await collectRunningRecipeNames(status.solo_entries, recipes) : [];

  // GXTD-1090 — surface not-installed models (from the remote registry) for
  // one-click evaluation; hide the section when there are none.
  const installed = new Set(recipes.map((r) => r.name));
  const notInstalled = candidates.filter((c) => !installed.has(c.name));

  return (
    <div>
      {notInstalled.length > 0 && <EvalCandidatesSection candidates={notInstalled} />}
      <RecipesBrowser recipes={recipes} runningRecipes={runningRecipes} />
    </div>
  );
}
