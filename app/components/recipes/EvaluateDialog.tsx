"use client";

import {useEffect, useMemo, useState} from "react";
import{parse, stringify} from "yaml";
import{CircleAlert, Loader2, Pencil, ShieldCheck} from "lucide-react";
import{Dialog} from "@/app/components/ui/Dialog";
import{Button} from "@/app/components/ui/Button";
import{Badge} from "@/app/components/ui/Badge";
import{Select} from "@/app/components/ui/Select";
import{Field, Input} from "@/app/components/ui/Field";
import{NumberField} from "@/app/components/ui/NumberField";
import{LOCAL_REGISTRY, requireEvalApi, type EvalProvenanceInput} from "./evalApi";
import type{EvalEntry, EvalTemplate, EvalValidationResult} from "@/lib/schemas";

type Doc = Record<string, any>;

interface EvaluateDialogProps {
  /** Recipe/entry name driving the dialog; null closes it. */
  recipeName: string | null;
  /** Upstream registry to resolve the source recipe from (candidate path). */
  recipeRegistry?: string | null;
  /** Edit an existing collection entry instead of templating upstream. */
  editMode?: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: (name: string) => void;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function parseText(text: string): Doc | null {
  try {
    const doc = parse(text);
    return doc && typeof doc === "object" ? (doc as Doc) : null;
  } catch {
    return null;
  }
}

function draftKey(name: string) {
  return `eval-draft:${name}`;
}

interface Draft {
  yaml: string;
  advanced: boolean;
}

function readDraft(name: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(name));
    if (!raw) return null;
    const obj = JSON.parse(raw) as Draft;
    return typeof obj.yaml === "string" ? obj : null;
  } catch {
    return null;
  }
}

function surfaceForDoc(doc: Doc | null): "tp1" | "tp2" {
  const max = Number(doc?.max_nodes ?? doc?.min_nodes);
  return Number.isFinite(max) && max >= 2 ? "tp2" : "tp1";
}

function hostForDoc(doc: Doc | null) {
  return doc?.metadata?.preferred_host === "jabber1" ? "jabber1" : "jabber2";
}

function str(v: unknown): string {
  return v == null ? "" : String(v);
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function envFromDoc(doc: Doc | null): {key: string; value: string}[] {
  const env = doc?.env;
  if (!env || typeof env !== "object") return [];
  return Object.entries(env).map(([key, value]) => ({key, value: str(value)}));
}

export function EvaluateDialog({
  recipeName,
  recipeRegistry,
  editMode = false,
  onOpenChange,
  onSaved,
}: EvaluateDialogProps) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [envRows, setEnvRows] = useState<{key: string; value: string}[]>([]);
  const [advanced, setAdvanced] = useState(false);
  const [template, setTemplate] = useState<EvalTemplate | null>(null);
  const [sourceEntry, setSourceEntry] = useState<EvalEntry | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [validState, setValidState] = useState<{
    state: "idle" | "loading" | "error" | "done";
    result?: EvalValidationResult;
    message?: string;
  }>({state: "idle"});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);

  // (Re)initialize when the dialog opens for a new name.
  useEffect(() => {
    if (!recipeName) return;
    let cancelled = false;
    setLoading(true);
    setDoc(null);
    setTemplate(null);
    setSourceEntry(null);
    setLoadError(null);
    setValidState({state: "idle"});
    setSaveError(null);
    setSaving(false);
    (async () => {
      try {
        const api = requireEvalApi();
        const draft = readDraft(recipeName);
        if (draft) {
          const parsed = parseText(draft.yaml);
          if (parsed) {
            if (!cancelled) {
              setDoc(parsed);
              setEnvRows(envFromDoc(parsed));
              setAdvanced(!!draft.advanced);
            }
            return;
          }
          localStorage.removeItem(draftKey(recipeName));
        }
        if (editMode) {
          const entry = await api.read({name: recipeName});
          const parsed = parseText(entry.yaml);
          if (!parsed) throw new Error("The stored recipe YAML could not be parsed.");
          if (!cancelled) {
            setSourceEntry(entry);
            setDoc(parsed);
            setEnvRows(envFromDoc(parsed));
          }
        } else {
          const t = await api.template({name: recipeName, registry: recipeRegistry ?? undefined});
          const parsed = parseText(t.starterYaml);
          if (!parsed) throw new Error("The generated starter YAML could not be parsed.");
          if (!cancelled) {
            setTemplate(t);
            setDoc(parsed);
            setEnvRows(envFromDoc(parsed));
          }
        }
      } catch (e) {
        if (!cancelled) setLoadError(errMsg(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [recipeName, editMode, recipeRegistry]);

  // Persist draft form state so Cancel -> Edit can resume it later.
  useEffect(() => {
    if (!recipeName || !doc) return;
    try {
      localStorage.setItem(
        draftKey(recipeName),
        JSON.stringify({yaml: stringify(doc, {lineWidth: 0}), advanced} as Draft),
      );
    } catch {
      // Non-fatal: draft persistence is best-effort.
    }
  }, [doc, advanced, recipeName]);

  const renderYaml = useMemo(
    () => (doc ? stringify(doc, {lineWidth: 0}) : ""),
    [doc],
  );

  if (!recipeName) return null;

  /** Copy-mutate the working YAML document and mark validation stale. */
  const apply = (fn: (d: Doc) => void) => {
    if (!doc) return;
    const next = structuredClone(doc);
    fn(next);
    setDoc(next);
    setEnvRows(envFromDoc(next));
    setValidState({state: "idle"});
  };

  const setTop = (key: string, value: string) =>
    apply((d) => {
      if (value === "") delete d[key];
      else d[key] = value;
    });

  const setDefault = (key: string, value: string) =>
    apply((d) => {
      if (!d.defaults || typeof d.defaults !== "object") d.defaults = {};
      if (value === "") {
        delete d.defaults[key];
        return;
      }
      const n = Number(value);
      d.defaults[key] = value !== "" && Number.isFinite(n) ? n : value;
    });

  const setDefaultNum = (key: string, value: number | null) =>
    apply((d) => {
      if (!d.defaults || typeof d.defaults !== "object") d.defaults = {};
      if (value !== null && Number.isFinite(value)) d.defaults[key] = value;
      else delete d.defaults[key];
    });

  const applySurface = (surface: "tp1" | "tp2", host: "jabber1" | "jabber2") =>
    apply((d) => {
      if (surface === "tp1") {
        d.min_nodes = 1;
        d.max_nodes = 1;
        d.solo_only = true;
      } else {
        d.min_nodes = 2;
        d.max_nodes = 2;
        delete d.solo_only;
      }
      if (!d.defaults || typeof d.defaults !== "object") d.defaults = {};
      d.defaults.tensor_parallel = surface === "tp2" ? 2 : 1;
      if (surface === "tp2") d.defaults.pipeline_parallel = 1;
      if (!d.metadata || typeof d.metadata !== "object") d.metadata = {};
      d.metadata.preferred_host = surface === "tp2" ? "both" : host;
    });

  const setHost = (host: "jabber1" | "jabber2") =>
    apply((d) => {
      if (!d.metadata || typeof d.metadata !== "object") d.metadata = {};
      d.metadata.preferred_host = host;
    });

  const applyEnv = (rows: {key: string; value: string}[]) =>
    apply((d) => {
      const env: Record<string, string> = {};
      for (const {key, value} of rows) {
        const k = key.trim();
        if (k && value !== "") env[k] = value;
      }
      if (Object.keys(env).length > 0) d.env = env;
      else delete d.env;
    });

  const runValidate = async () => {
    if (!doc) return;
    setValidState({state: "loading"});
    try {
      const result = await requireEvalApi().validate({yaml: renderYaml});
      setValidState({state: "done", result});
    } catch (e) {
      setValidState({state: "error", message: errMsg(e)});
    }
  };

  const runSave = async () => {
    if (!doc || saving) return;
    const name = str(doc.name ?? recipeName).trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(name)) {
      setSaveError("Recipe name must match [a-z0-9][a-z0-9._-]{0,63}.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const api = requireEvalApi();
      let provenance: EvalProvenanceInput = {};
      if (sourceEntry) {
        provenance = {
          source_recipe: sourceEntry.source_recipe ?? undefined,
          source_model: sourceEntry.model ?? undefined,
          source_registry: LOCAL_REGISTRY,
        };
      } else if (template?.source) {
        const s = template.source;
        provenance = {
          source_recipe: s.recipe ?? undefined,
          source_registry: s.registry ?? undefined,
          source_ref: s.ref ?? undefined,
          source_model: s.model ?? undefined,
        };
      }
      await api.save({name, yaml: renderYaml, provenance});
      localStorage.removeItem(draftKey(name));
      onOpenChange(false);
      onSaved?.(name);
    } catch (e) {
      setSaveError(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  const discardDraft = () => {
    localStorage.removeItem(draftKey(recipeName));
    setCancelOpen(false);
    onOpenChange(false);
  };

  const surface = surfaceForDoc(doc);
  const host = hostForDoc(doc);
  const busy = loading || saving || validState.state === "loading";
  const defaults =
    doc?.defaults && typeof doc.defaults === "object" ? doc.defaults : {};
  const hint = (field: string) => {
    const h =
      template?.essentials?.[field] ??
      template?.essentials?.[`defaults.${field}`];
    return typeof h === "string" && h.length > 0 ? h : undefined;
  };
  const surfaceOptions = [
    {
      value: "tp1",
      label: "TP1 — single Spark",
      description: "max_nodes: 1 (default host: jabber2)",
    },
    {
      value: "tp2",
      label: "TP2 — both Sparks",
      description: "min_nodes: 2, max_nodes: 2",
    },
  ];

  return (
    <>
      <Dialog open onOpenChange={onOpenChange}>
        <Dialog.Content
          size="xl"
          title={`${editMode ? "Edit" : "Evaluate"} ${recipeName}`}
          description={
            editMode
              ? "Adjust the stored evaluation recipe. Saving re-writes the file in the local collection and keeps its flow state and provenance."
              : "Preview a locally built recipe derived from this upstream recipe. Validate it before saving to the evaluation collection."
          }
        >

          <div className="max-h-[62vh] overflow-y-auto space-y-3">
            {loadError && (
              <div className="flex items-start gap-2 p-3 rounded-lg border border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950">
                <CircleAlert size={16} className="mt-0.5 shrink-0 text-red-600 dark:text-red-400" />
                <p className="text-sm text-red-700 dark:text-red-300">{loadError}</p>
              </div>
            )}
            {loading && (
              <div className="flex items-center gap-2 p-3 text-sm text-zinc-500">
                <Loader2 size={16} className="animate-spin" />
                Loading recipe template…
              </div>
            )}
            {doc && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {!editMode && template?.source && (template.source.registry || template.source.ref) ? (
                    <Field label="Source builder repo" help="Where this recipe was pulled from — the upstream registry and model it was derived from." className="sm:col-span-2">
                      <div className="flex flex-wrap items-center gap-x-3 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs font-mono text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
                        <span className="font-medium">{template.source.registry ? `@${template.source.registry}/${recipeName}` : template.source.recipe}</span>
                        {template.source.model && (
                          <span className="text-zinc-500 dark:text-zinc-400">{template.source.model}</span>
                        )}
                      </div>
                    </Field>
                  ) : null}
                  <Field label="Surface" help="Node range and tensor parallelism follow the selected surface.">
                    <Select
                      value={surface}
                      onValueChange={(v) =>
                        applySurface(
                          v as "tp1" | "tp2",
                          host as "jabber1" | "jabber2",
                        )
                      }
                      options={surfaceOptions}
                      disabled={busy}
                    />
                  </Field>
                  <Field
                    label={surface === "tp1" ? "Host (TP1)" : "Cluster (TP2)"}
                    help={surface === "tp1" ? "TP1 runs on a single Spark." : "TP2 spans both Sparks."}
                  >
                    <Select
                      value={surface === "tp2" ? "both" : host}
                      onValueChange={(v) => {
                        if (surface === "tp1" && (v === "jabber1" || v === "jabber2"))
                          setHost(v);
                        else if (surface === "tp2" && (v === "jabber1" || v === "jabber2"))
                          applySurface("tp1", v);
                      }}
                      options={
                        surface === "tp2"
                          ? [{value: "both", label: "jabber1 + jabber2", description: "both Sparks"}]
                          : [
                              {value: "jabber2", label: "jabber2", description: "single Spark (default)"},
                              {value: "jabber1", label: "jabber1", description: "single Spark"},
                            ]
                      }
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Recipe name" help="Filenames in the local collection use [a-z0-9][a-z0-9._-]{0,63}." error={saveError && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(str(doc.name).trim()) ? "Invalid recipe name." : undefined}>
                    <Input
                      value={str(doc.name)}
                      onChange={(e) => setTop("name", e.target.value)}
                      placeholder="my-model-tp1"
                      className="font-mono"
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Model" help={hint("model")}>
                    <Input
                      value={str(doc.model)}
                      onChange={(e) => setTop("model", e.target.value)}
                      placeholder="org/model"
                      className="font-mono"
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Model revision (GIT_SHA)" help={hint("model_revision")} className="sm:col-span-2">
                    <Input
                      value={str(doc.model_revision)}
                      onChange={(e) => setTop("model_revision", e.target.value)}
                      placeholder="41dc3f0… (full commit)"
                      className="font-mono"
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Container" help={hint("container")} className="sm:col-span-2">
                    <Input
                      value={str(doc.container)}
                      onChange={(e) => setTop("container", e.target.value)}
                      placeholder="org/image:ref"
                      className="font-mono"
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Description" className="sm:col-span-2">
                    <Input
                      value={str(doc.description)}
                      onChange={(e) => setTop("description", e.target.value)}
                      placeholder="Short public description"
                      disabled={busy}
                    />
                  </Field>
                  <Field label="Serve port (defaults.port)" help={hint("port")}>
                    <NumberField
                      value={num(defaults.port)}
                      onValueChange={(v) => setDefaultNum("port", v)}
                      min={1}
                      max={65535}
                      className="sm:w-full"
                    />
                  </Field>
                  <Field label="Max model len (defaults.max_model_len)" help={hint("max_model_len")}>
                    <NumberField
                      value={num(defaults.max_model_len)}
                      onValueChange={(v) => setDefaultNum("max_model_len", v)}
                      min={1}
                      step={1024}
                      className="sm:w-full"
                    />
                  </Field>
                </div>

                <div className="flex flex-col gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                      onClick={() => setAdvanced((a) => !a)}
                    >
                      <Pencil size={12} />
                      {advanced ? "Hide advanced fields" : "Show advanced fields"}
                    </button>
                    {advanced && (
                      <>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          {defaults.tensor_parallel !== undefined && (
                            <Field label="Tensor parallel">
                              <NumberField value={num(defaults.tensor_parallel)} onValueChange={(v) => setDefaultNum("tensor_parallel", v)} min={1} max={8} className="sm:w-full" />
                            </Field>
                          )}
                          {defaults.pipeline_parallel !== undefined && (
                            <Field label="Pipeline parallel">
                              <NumberField value={num(defaults.pipeline_parallel)} onValueChange={(v) => setDefaultNum("pipeline_parallel", v)} min={1} max={4} className="sm:w-full" />
                            </Field>
                          )}
                          {defaults.gpu_memory_utilization !== undefined && (
                            <Field label="GPU memory utilization">
                              <NumberField value={num(defaults.gpu_memory_utilization)} onValueChange={(v) => setDefaultNum("gpu_memory_utilization", v)} min={0} max={1} step={0.05} className="sm:w-full" />
                            </Field>
                          )}
                          {["max_num_seqs", "max_num_batched_tokens", "block_size", "num_speculative_tokens"].map(
                            (k) =>
                              defaults[k] !== undefined ? (
                                <Field key={k} label={k}>
                                  <NumberField value={num(defaults[k])} onValueChange={(v) => setDefaultNum(k, v)} min={0} className="sm:w-full" />
                                </Field>
                              ) : null,
                          )}
                          {doc.runtime !== undefined && (
                            <Field label="Runtime">
                              <Input value={str(doc.runtime)} onChange={(e) => setTop("runtime", e.target.value)} className="font-mono" disabled={busy} />
                            </Field>
                          )}
                          {doc.builder !== undefined && (
                            <Field label="Builder">
                              <Input value={str(doc.builder)} onChange={(e) => setTop("builder", e.target.value)} className="font-mono" disabled={busy} />
                            </Field>
                          )}
                        </div>
                        <div className="flex flex-col gap-2">
                          <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">Environment (defaults.env passthrough)</span>
                          {envRows.map((row, i) => (
                            <div key={i} className="grid grid-cols-2 sm:grid-cols-[1fr_2fr_auto] gap-2">
                              <Input
                                value={row.key}
                                onChange={(e) => {
                                  const next = envRows.map((r, j) => (j === i ? {...r, key: e.target.value} : r));
                                  setEnvRows(next);
                                  applyEnv(next);
                                }}
                                placeholder="KEY"
                                className="font-mono"
                                disabled={busy}
                              />
                              <Input
                                value={row.value}
                                onChange={(e) => {
                                  const next = envRows.map((r, j) => (j === i ? {...r, value: e.target.value} : r));
                                  setEnvRows(next);
                                  applyEnv(next);
                                }}
                                placeholder="value"
                                className="font-mono"
                                disabled={busy}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                  const next = envRows.filter((_, j) => j !== i);
                                  setEnvRows(next);
                                  applyEnv(next);
                                }}
                                disabled={busy}
                              >
                                Remove
                              </Button>
                            </div>
                          ))}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              const next = [...envRows, {key: "", value: ""}];
                              setEnvRows(next);
                              applyEnv(next);
                            }}
                            disabled={busy}
                          >
                            + Add env var
                          </Button>
                        </div>
                        <details>
                          <summary className="text-xs font-medium text-zinc-700 cursor-pointer select-none dark:text-zinc-300">
                            Recipe YAML (sent to validate/save)
                          </summary>
                          <pre className="mt-2 max-h-64 overflow-auto rounded-md border border-zinc-200 bg-zinc-50 p-2 text-[11px] leading-relaxed font-mono text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                            {renderYaml}
                          </pre>
                        </details>
                      </>
                    )}
                  </div>
                  <div className="flex flex-col gap-1.5">
                  {template?.essentials && Object.keys(template.essentials).length > 0 && (
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Essential fields per the sparks recon: model, model_revision
                      (GIT_SHA), runtime/builder, container, node range
                      (TP1=jabber2 / TP2=both Sparks), TP/PP, bind (port/host).
                    </p>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <ValidationSection state={validState} />
            {saveError && <p className="text-xs text-red-600 dark:text-red-400">{saveError}</p>}
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setCancelOpen(true)} disabled={busy}>
                Cancel
              </Button>
              <Button variant="secondary" size="sm" onClick={() => void runValidate()} disabled={busy || !doc}>
                {validState.state === "loading" ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
                Validate
              </Button>
              <span className="flex-1" />
              {validState.state === "done" && validState.result && (
                validState.result.valid ? <Badge tone="green">Valid</Badge> : <Badge tone="red">Invalid</Badge>
              )}
              <Button size="sm" onClick={() => void runSave()} disabled={busy || !doc}>
                {saving ? <Loader2 size={14} className="animate-spin" /> : null}
                Save
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={(o) => !o && setCancelOpen(false)}>
        <Dialog.Content
          size="md"
          title="Keep the draft or discard it?"
          description="Editing keeps the form state saved locally so you can resume this evaluation from the recipe list or the Evaluation panel. Discard clears the saved draft."
        >
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setCancelOpen(false);
                onOpenChange(false);
              }}
            >
              Edit / keep draft
            </Button>
            <Button variant="danger" size="sm" onClick={discardDraft}>
              Discard draft
            </Button>
          </div>
        </Dialog.Content>
      </Dialog>
    </>
  );
}

function ValidationSection({
  state,
}: {
  state: {
    state: "idle" | "loading" | "error" | "done";
    result?: EvalValidationResult;
    message?: string;
  };
}) {
  if (state.state === "loading") {
    return (
      <div className="flex items-center gap-2 text-xs text-zinc-500">
        <Loader2 size={13} className="animate-spin" />
        Running <code className="font-mono">sparkrun recipe validate</code>…
      </div>
    );
  }
  if (state.state === "error") {
    return (
      <p className="text-xs text-red-600 dark:text-red-400">Validator failed: {state.message}</p>
    );
  }
  if (state.state === "done" && state.result) {
    if (state.result.valid) {
      return (
        <p className="text-xs text-emerald-700 dark:text-emerald-300">
          Valid — no blocking issues from <code className="font-mono">sparkrun recipe validate</code>.
        </p>
      );
    }
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-red-600 dark:text-red-400">
          Invalid — {state.result.issues.length} issue(s) from{" "}
          <code className="font-mono">sparkrun recipe validate</code>:
        </p>
        <ul className="flex flex-col gap-1">
          {state.result.issues.map((issue, i) => (
            <li key={i} className="flex items-start gap-2 text-xs">
              <Badge
                tone={issue.severity === "error" ? "red" : issue.severity === "warning" ? "amber" : "sky"}
                className="mt-px shrink-0"
              >
                {issue.severity}
              </Badge>
              <span className="min-w-0 text-zinc-700 dark:text-zinc-300">
                <span className="font-mono text-zinc-500">{issue.code}: </span>
                {issue.message}
                {issue.deprecation ? " (deprecation)" : ""}
                {issue.fix ? <span className="text-zinc-500"> Fix: {issue.fix}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return null;
}
