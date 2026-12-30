"use client";
import { useState } from "react";
import { ScrollText, Loader2 } from "lucide-react";
import Link from "next/link";
import { Card, CardBody, CardHeader, CardTitle } from "@/app/components/ui/Card";
import { Button } from "@/app/components/ui/Button";
import { RecipeShowDialog } from "@/app/components/recipes/RecipeShowDialog";
import { useWorkloadHealth } from "@/app/components/useWorkloadHealth";
import type { Workload } from "@/lib/schemas";
import type { RunningRecipeDisplay } from "@/lib/runningRecipes";
import { parseWorkloadUptime } from "@/lib/workloadStatus";
import { formatWorkloadTitle } from "@/lib/workloadTitle";

export function WorkloadCard({
  workload,
  recipe,
}: {
  workload: Workload;
  recipe?: RunningRecipeDisplay;
}) {
  const [recipeOpen, setRecipeOpen] = useState(false);
  const health = useWorkloadHealth(workload.cluster_id);

  const label = formatWorkloadTitle(workload);
  const uptime = parseWorkloadUptime(workload.status);
  const recipeShowKey = recipe?.registeredName ?? workload.meta.recipe;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">{label}</CardTitle>
        </CardHeader>
        <CardBody className="flex flex-col gap-3 text-sm">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {recipe && (
              <>
                <dt className="text-zinc-500 dark:text-zinc-400">Recipe</dt>
                <dd>
                  {recipeShowKey ? (
                    <button
                      type="button"
                      onClick={() => setRecipeOpen(true)}
                      className="cursor-pointer font-medium text-sky-600 hover:underline dark:text-sky-400"
                    >
                      {recipe.label}
                    </button>
                  ) : (
                    <span className="font-medium text-zinc-700 dark:text-zinc-300">
                      {recipe.label}
                    </span>
                  )}
                </dd>
              </>
            )}
            {workload.meta.port && (
              <>
                <dt className="text-zinc-500 dark:text-zinc-400">Port</dt>
                <dd className="font-mono text-zinc-700 dark:text-zinc-300">{workload.meta.port}</dd>
              </>
            )}
            {workload.host && (
              <>
                <dt className="text-zinc-500 dark:text-zinc-400">Host</dt>
                <dd className="font-mono text-zinc-700 dark:text-zinc-300">{workload.host}</dd>
              </>
            )}
            {uptime && (
              <>
                <dt className="text-zinc-500 dark:text-zinc-400">Uptime</dt>
                <dd className="text-zinc-700 dark:text-zinc-300">{uptime}</dd>
              </>
            )}
            <dt className="text-zinc-500 dark:text-zinc-400">Status</dt>
            <dd>
              <ReadyBadge health={health} containerStatus={workload.status} />
            </dd>
          </dl>
          <div className="flex justify-end gap-2 pt-2">
            <Link href={`/logs/${workload.cluster_id}`}>
              <Button variant="ghost" size="sm">
                <ScrollText size={14} />
                Logs
              </Button>
            </Link>
          </div>
        </CardBody>
      </Card>
      {recipe && recipeShowKey && (
        <RecipeShowDialog
          name={recipeShowKey}
          title={recipe.label}
          open={recipeOpen}
          onOpenChange={(o) => !o && setRecipeOpen(false)}
          showLaunch={false}
        />
      )}
    </>
  );
}

function ReadyBadge({
  health,
  containerStatus,
}: {
  health: ReturnType<typeof useWorkloadHealth>;
  containerStatus?: string;
}) {
  if (health.ready) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
        <span className="text-zinc-700 dark:text-zinc-300">Ready</span>
      </span>
    );
  }
  if (health.state === "loading") {
    // First probe in flight — show the docker status if we have it so the
    // card isn't blank during the initial poll.
    return (
      <span className="inline-flex items-center gap-1.5">
        <Loader2 size={10} className="animate-spin text-zinc-400" />
        <span className="text-zinc-500 capitalize dark:text-zinc-400">
          {containerStatus ?? "Checking…"}
        </span>
      </span>
    );
  }
  if (health.state === "starting") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <Loader2 size={10} className="animate-spin text-amber-500" />
        <span className="text-amber-700 dark:text-amber-300">Starting…</span>
      </span>
    );
  }
  // unreachable / not_found
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
      <span className="text-red-700 dark:text-red-300" title={health.reason ?? undefined}>
        Unreachable
      </span>
    </span>
  );
}
