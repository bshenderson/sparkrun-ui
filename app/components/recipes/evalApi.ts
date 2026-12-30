import { rpc } from "@/lib/rpc/client";
import type {
  EvalCandidate,
  EvalEntry,
  EvalIssue,
  EvalTemplate,
  EvalValidationResult,
} from "@/lib/schemas";
import { evalGroupLabel } from "@/lib/eval-group-label";

/**
 * Typed thin wrapper over the `eval` RPC namespace (lib/rpc/router.ts).
 *
 * The template/validate/save/list/read/promote/remove procedures ship with
 * phase B of the eval lane (recorded in the `eval` client namespace already —
 * no indirection needed); this wrapper keeps components from depending on
 * the raw client identity directly and gives stable error fields
 * (`errorCode`/`errorInput`) to the Evaluate dialog.
 *
 * Read-model semantics — the whole lane is read-only against the *installed*
 * registry: `candidates` runs `sparkrun list --all --json` to find not-installed
 * models; `template` builds a draft skeleton from the model's essentials;
 * `save` writes into the local SPARKRUN_REGISTRY_PATH collection and never
 * ships the result back to the installed registry. `promote` gates on
 * `metadata.last_run_success === true`; `remove` refuses to delete validated
 * recipes.
 */

export type EvalFlow = "validated" | "evaluated" | (string & {});
export type EvalSurface = "tp1" | "tp2";

export const LOCAL_REGISTRY = "homelab";

export interface EvalGroup {
  label: string;
  entries: EvalEntry[];
}

/** Provenance recorded when a recipe is saved into the local eval collection. */
export interface EvalProvenanceInput {
  source_model?: string;
  source_registry?: string;
  source_recipe?: string;
  source_ref?: string;
  source_model_revision?: string;
  saved_at?: string;
}

export interface EvalApi {
  candidates(input?: { registry?: string }): Promise<EvalCandidate[]>;
  template(input: {
    name: string;
    model?: string;
    registry?: string;
    surface?: EvalSurface;
  }): Promise<EvalTemplate>;
  validate(input: { yaml: string }): Promise<EvalValidationResult>;
  save(input: {
    name: string;
    yaml: string;
    provenance?: EvalProvenanceInput;
  }): Promise<{
    path: string;
    ref: string | null;
    committed: boolean;
    entry: EvalEntry;
  }>;
  list(): Promise<EvalEntry[]>;
  read(input: { name: string }): Promise<EvalEntry>;
  promote(input: { name: string }): Promise<{
    entry: EvalEntry;
    ref: string | null;
    committed: boolean;
  }>;
  remove(input: { name: string }): Promise<{
    removed: true;
    ref: string | null;
    committed: boolean;
  }>;
}

function requireEvalApi(): EvalApi {
  return rpc.eval as unknown as EvalApi;
}

export { requireEvalApi };

/** Map a tp1/tp2 surface to its display group label, mirroring the
 * control page's validated recipe groups so promoted entries
 * land in the matching sub-panel. */
export function evalSurfaceGroupLabel(
  surface?: string | null,
  preferredHost?: string | null,
): string {
  return evalGroupLabel({ surface, preferred_host: preferredHost });
}

/** Extract the actionable fix hint from a validation issue, if any. */
export function firstFix(issue: EvalIssue): string | null {
  return issue.fix ?? null;
}
