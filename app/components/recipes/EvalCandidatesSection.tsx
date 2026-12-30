"use client";

import { useState } from "react";
import { Button } from "@/app/components/ui/Button";
import type { EvalCandidate } from "@/lib/schemas";
import { EvaluateDialog } from "./EvaluateDialog";

interface EvalCandidatesSectionProps {
  candidates: EvalCandidate[];
  onSaved?: () => void;
}

/**
 * GXTD-1090 — recipes-page entry point for evaluating models that are not yet
 * installed locally. Lists registry candidates (from `eval.candidates`) with an
 * Evaluate button that opens the existing {@link EvaluateDialog} in non-edit
 * mode, reusing the dialog's template/validate/save flow unchanged.
 */
export function EvalCandidatesSection({ candidates, onSaved }: EvalCandidatesSectionProps) {
  const [active, setActive] = useState<{ name: string; registry?: string } | null>(null);

  if (candidates.length === 0) return null;

  return (
    <section className="mb-6 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-1 text-sm font-medium text-zinc-700 dark:text-zinc-300">
        Not installed — evaluate a model
      </div>
      <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
        Models available in the registry but not yet installed locally. Pick one to draft an eval
        recipe, validate it, and save it to your local git collection with provenance.
      </p>
      <div className="flex flex-col gap-2">
        {candidates.map((c) => (
          <div
            key={c.name}
            className="flex items-center justify-between gap-3 rounded-md border border-zinc-100 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-800/40"
          >
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-zinc-800 dark:text-zinc-100">
                {c.name}
              </div>
              <div className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                {[c.model, c.registry].filter(Boolean).join(" · ") || "no details"}
              </div>
            </div>
            <Button size="sm" onClick={() => setActive({name: c.name, registry: c.registry})}>
              Evaluate
            </Button>
          </div>
        ))}
      </div>
      {active && (
        <EvaluateDialog
          recipeName={active.name}
          recipeRegistry={active.registry ?? null}
          onOpenChange={(open) => {
            if (!open) setActive(null);
          }}
          onSaved={onSaved}
        />
      )}
    </section>
  );
}
