"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { BenchmarkSummary } from "@/lib/state";
import { buildBenchmarkGroups, type L1Group, type RecipeGroup } from "@/lib/benchmarkGroups";

interface BenchmarkGroupsProps {
  benchmarks: BenchmarkSummary[];
}

/**
 * GXTD-1093 — hierarchical benchmark presentation. Groups the flat run list by
 * parsed model nomenclature (L1 family[-size], L2 [-precision][-variant]),
 * collapsed to the recipe level by default; each run links to its single-run
 * detail page (/benchmarks/[id]) where consolidated metrics + charts live.
 */
export function BenchmarkGroups({ benchmarks }: BenchmarkGroupsProps) {
  const groups = useMemo(() => buildBenchmarkGroups(benchmarks), [benchmarks]);

  if (groups.length === 0) {
    return <p className="text-sm text-zinc-500 dark:text-zinc-400">No benchmark runs yet.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <L1Section key={group.key} group={group} />
      ))}
    </div>
  );
}

function L1Section({ group }: { group: L1Group<BenchmarkSummary> }) {
  const [open, setOpen] = useState(true);
  return (
    <section className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="text-sm font-medium text-zinc-800 dark:text-zinc-100">{group.label}</span>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">
          {group.recipes.length} recipe{group.recipes.length === 1 ? "" : "s"} · {group.runCount} run
          {group.runCount === 1 ? "" : "s"}
        </span>
      </button>
      {open && (
        <div className="flex flex-col divide-y divide-zinc-100 dark:divide-zinc-800">
          {group.recipes.map((recipe) => (
            <RecipeRow key={recipe.key} recipe={recipe} />
          ))}
        </div>
      )}
    </section>
  );
}

function RecipeRow({ recipe }: { recipe: RecipeGroup<BenchmarkSummary> }) {
  const [expanded, setExpanded] = useState(false);
  const completed = recipe.runs.filter((r) => r.item.status === "completed").length;
  const failed = recipe.runs.filter((r) => r.item.status === "failed").length;
  const dates = recipe.runs.map((r) => String(r.item.startedAt ?? "")).filter(Boolean);
  const range =
    dates.length > 1 ? `${dates[dates.length - 1].slice(0, 10)} → ${dates[0].slice(0, 10)}` : dates[0]?.slice(0, 10) ?? "—";

  return (
    <div className="px-4 py-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <span className="truncate text-sm text-zinc-700 dark:text-zinc-200">
          {recipe.label}
          {recipe.l2 && <span className="text-xs text-zinc-400">{recipe.l2}</span>}
        </span>
        <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
          {recipe.runs.length} run{recipe.runs.length === 1 ? "" : "s"} · {completed} ok
          {failed > 0 ? ` · ${failed} failed` : ""} · {range}
        </span>
      </button>
      {expanded && (
        <ul className="mt-2 flex flex-col gap-1 pl-3">
          {recipe.runs.map((run) => (
            <li key={run.item.id} className="flex items-center gap-2 text-xs">
              <Link href={`/benchmarks/${run.item.id}`} className="text-sky-600 hover:underline dark:text-sky-400">
                {run.item.id}
              </Link>
              <span className={`rounded px-1.5 py-0.5 ${statusTone(run.item.status)}`}>{run.item.status}</span>
              <span className="text-zinc-500 dark:text-zinc-400">
                {String(run.item.startedAt ?? "").slice(0, 16).replace("T", " ") || "no start"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function statusTone(status: BenchmarkSummary["status"]): string {
  switch (status) {
    case "completed":
      return "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300";
    case "failed":
      return "bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300";
    case "running":
      return "bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300";
    default:
      return "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300";
  }
}
