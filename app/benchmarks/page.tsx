import { serverClient } from "@/lib/rpc/server";
import { RunBenchmarkPanel } from "@/app/components/benchmarks/RunBenchmarkPanel";
import { BenchmarkGroups } from "@/app/components/benchmarks/BenchmarkGroups";

export const dynamic = "force-dynamic";

export default async function BenchmarksPage() {
  const benchmarks = await serverClient.benchmarks.list();

  // Best-effort recipe-name suggestions for the Run benchmark panel; a missing
  // or differently-shaped `recipes` procedure simply leaves the field free-text.
  let recipeNames: string[] | undefined;
  try {
    const client = serverClient as unknown as { recipes?: { list?: () => Promise<unknown> } };
    const recipes = await client.recipes?.list?.();
    if (Array.isArray(recipes)) {
      recipeNames = recipes.map((r) => (r as { name?: string }).name).filter((n): n is string => Boolean(n));
    }
  } catch {
    // ignore — free-text still works
  }

  return (
    <div>
      <RunBenchmarkPanel recipeNames={recipeNames} />
      <h2 className="mb-3 mt-6 text-sm font-medium text-zinc-700 dark:text-zinc-300">Results</h2>
      <BenchmarkGroups benchmarks={benchmarks} />
    </div>
  );
}
