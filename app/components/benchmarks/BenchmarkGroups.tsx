"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { BenchmarkSummary } from "@/lib/state";
import { rpc } from "@/lib/rpc/client";
import { AlertDialog } from "@/app/components/ui/Dialog";
import { Button } from "@/app/components/ui/Button";
import {
  buildBenchmarkGroups,
  type DateToolGroup,
  type ModelGroup,
} from "@/lib/benchmarkGroups";

interface BenchmarkGroupsProps {
  benchmarks: BenchmarkSummary[];
}

/**
 * GXTD-1093 / tool+date grouping — hierarchical benchmark presentation.
 *
 *   L1  model / recipe name                         (collapsible)
 *   L2  run date + framework ("tool"), N runs - M ok (collapsible)
 *   L3  individual benchmarks, newest first         (link + status + time + Delete)
 *
 * Each run links to its single-run detail page (/benchmarks/[id]) where the
 * consolidated metrics live. The per-run Delete button removes that benchmark
 * from the cache and disk after a confirmation dialog; the list then refreshes.
 */
export function BenchmarkGroups({ benchmarks }: BenchmarkGroupsProps) {
  // Local working copy so a delete reflects in this view without re-rendering
  // the whole page; refresh() refetches the authoritative list from the server.
  const [items, setItems] = useState<BenchmarkSummary[]>(benchmarks);
  const [removing, setRemoving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; label: string } | null>(null);

  const groups = useMemo(() => buildBenchmarkGroups(items), [items]);

  async function refresh() {
    try {
      setItems(await rpc.benchmarks.list());
    } catch {
      // Leave the current list in place if the refetch fails.
    }
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    const target = pendingDelete;
    setRemoving(true);
    try {
      await rpc.benchmarks.remove({ id: target.id });
      // Drop it locally for immediate feedback, then reconcile with the server.
      setItems((prev) => prev.filter((b) => b.id !== target.id));
      void refresh();
    } finally {
      setRemoving(false);
    }
  }

  if (groups.length === 0) {
    return <p className="text-sm text-zinc-500 dark:text-zinc-400">No benchmark runs yet.</p>;
  }

  return (
    <>
      <div className="flex flex-col gap-4">
        {groups.map((group) => (
          <ModelSection key={group.key} group={group} onDelete={(id, label) => setPendingDelete({ id, label })} />
        ))}
      </div>

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !removing) setPendingDelete(null);
        }}
        title="Remove benchmark?"
        description={`This removes ${pendingDelete?.label ?? "the selected run"} from the cache and disk. This cannot be undone.`}
        confirmLabel={removing ? "Removing…" : "Remove"}
        cancelLabel="Cancel"
        destructive
        onConfirm={confirmDelete}
      />
    </>
  );
}

function ModelSection({
  group,
  onDelete,
}: {
  group: ModelGroup<BenchmarkSummary>;
  onDelete: (id: string, label: string) => void;
}) {
  const [open, setOpen] = useState(true);
  const okCount = group.groups.reduce((n, g) => n + g.okCount, 0);

  return (
    <section className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="truncate text-sm font-semibold text-zinc-800 dark:text-zinc-100">{group.label}</span>
        <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
          {group.runCount} run{group.runCount === 1 ? "" : "s"} · {okCount} ok
        </span>
      </button>
      {open && (
        <div className="flex flex-col divide-y divide-zinc-100 dark:divide-zinc-800">
          {group.groups.map((dt) => (
            <DateToolRow key={dt.key} group={dt} onDelete={onDelete} />
          ))}
        </div>
      )}
    </section>
  );
}

function DateToolRow({
  group,
  onDelete,
}: {
  group: DateToolGroup<BenchmarkSummary>;
  onDelete: (id: string, label: string) => void;
}) {
  const [expanded, setExpanded] = useState(true);

  return (
    <div className="px-4 py-2">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-3 text-left"
      >
        <span className="truncate pl-3 text-sm text-zinc-700 dark:text-zinc-200">
          {group.dateLabel || "—"} - {group.toolLabel}
        </span>
        <span className="shrink-0 text-xs text-zinc-500 dark:text-zinc-400">
          {group.runCount} run{group.runCount === 1 ? "" : "s"} - {group.okCount} ok
        </span>
      </button>
      {expanded && (
        <ul className="mt-2 flex flex-col gap-1 pl-6">
          {group.runs.map((run) => (
            <RunRow key={run.item.id} run={run.item} onDelete={onDelete} />
          ))}
        </ul>
      )}
    </div>
  );
}

function RunRow({
  run,
  onDelete,
}: {
  run: BenchmarkSummary;
  onDelete: (id: string, label: string) => void;
}) {
  const started = String(run.startedAt ?? "").slice(0, 16).replace("T", " ");

  return (
    <li className="flex items-center gap-3 text-xs">
      <Link href={`/benchmarks/${run.id}`} className="text-sky-600 hover:underline dark:text-sky-400">
        {run.id}
      </Link>
      <span className={`rounded px-1.5 py-0.5 ${statusTone(run.status)}`}>{run.status}</span>
      <span className="text-zinc-500 dark:text-zinc-400">{started ? `completed ${started}` : "no start time"}</span>
      <Button variant="ghost" size="sm" onClick={() => onDelete(run.id, run.id)} className="ml-auto text-red-600 hover:bg-red-50 dark:text-red-400">
        Delete
      </Button>
    </li>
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
