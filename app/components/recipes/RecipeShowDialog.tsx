"use client";
import { useEffect, useMemo, useState } from "react";
import { parse as parseYaml } from "yaml";
import { Loader2 } from "lucide-react";
import { Dialog } from "@/app/components/ui/Dialog";
import { Button } from "@/app/components/ui/Button";
import { Badge } from "@/app/components/ui/Badge";
import { YamlEditor } from "@/app/components/launch/YamlEditor";
import { rpc } from "@/lib/rpc/client";
import { parseRecipeShow, registryPrefix } from "@/lib/recipeShowParser";

const cache = new Map<string, string>();

type Doc = Record<string, any>;

function str(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** Read-only field row mirroring the Evaluate dialog's base/advanced grid. */
function Row({ label, value, wide }: { label: string; value?: string | null; wide?: boolean }) {
  const empty = !value || String(value).trim() === "";
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</div>
      <div
        className={`mt-1 rounded-md border px-3 py-1.5 text-sm ${
          empty
            ? "border-dashed border-zinc-200 text-zinc-400 dark:border-zinc-800"
            : "font-mono text-zinc-800 dark:text-zinc-200 border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900/60"
        }`}
      >
        {empty ? "—" : String(value)}
      </div>
    </div>
  );
}

/** Read-only environment list. */
function EnvList({ env }: { env: Record<string, string> }) {
  const rows = Object.entries(env);
  if (rows.length === 0) return null;
  return (
    <div className="rounded-md border border-zinc-200 dark:border-zinc-800 p-3">
      <div className="mb-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">Environment</div>
      <ul className="space-y-0.5 text-xs font-mono text-zinc-700 dark:text-zinc-300">
        {rows.map(([key, value]) => (
          <li key={key}>
            {key}={value || ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Read-only command block (continuation backslashes already stripped upstream). */
function CommandBlock({ command }: { command: string }) {
  return (
    <div className="rounded-md border border-zinc-200 dark:border-zinc-800 p-3">
      <div className="mb-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">Command</div>
      <pre className="whitespace-pre-wrap break-words text-xs font-mono text-zinc-700 dark:text-zinc-300">
        {command}
      </pre>
    </div>
  );
}

/**
 * GXTD-1094 — read-only recipe detail, mirroring the Evaluate dialog's field set.
 * Opens from a model name on the recipes page; shows base fields plus an Advanced
 * section (defaults + environment + command + VRAM estimation + raw text). No editing controls.
 *
 * `sparkrun recipe show` emits a human-formatted summary that is NOT valid YAML
 * (recipe names start with "@"), so we parse its layout directly via
 * {@link parseRecipeShow}. Recipes whose content is genuine raw YAML fall back to
 * a document-based view, and anything unrecognizable shows the raw text.
 */
export function RecipeShowDialog({
  name,
  title,
  open,
  onOpenChange,
  running = false,
}: {
  name: string;
  /** Optional display title (defaults to `name`). Useful when `name` is a file path. */
  title?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  running?: boolean;
  /** Accepted for call-site compatibility; this view is read-only and never launches. */
  showLaunch?: boolean;
}) {
  const [text, setText] = useState<string | null>(() => cache.get(name) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    if (!open) return;
    const cached = cache.get(name);
    if (cached) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setText(cached);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAdvanced(false);
    rpc.recipes
      .show({ name })
      .then((r) => {
        if (cancelled) return;
        cache.set(name, r.text);
        setText(r.text);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, name]);

  // Primary: parse the human `recipe show` summary layout directly.
  const parsed = useMemo(() => (text == null ? null : parseRecipeShow(text)), [text]);

  // Fallbacks for content that is genuine raw YAML rather than a summary.
  const doc: Doc | null = useMemo(() => {
    if (text == null || parsed) return null;
    try {
      const d = parseYaml(text);
      return d && typeof d === "object" ? (d as Doc) : null;
    } catch {
      return null;
    }
  }, [text, parsed]);

  const defaults: Record<string, any> = doc?.defaults && typeof doc.defaults === "object" ? doc.defaults : {};
  const metadata: Record<string, any> = doc?.metadata && typeof doc.metadata === "object" ? doc.metadata : {};
  const envRows: { key: string; value: string }[] = useMemo(() => {
    const env = doc?.env;
    if (!env || typeof env !== "object") return [];
    return Object.entries(env).map(([key, value]) => ({ key, value: str(value) }));
  }, [doc]);

  // `sparkrun recipe show` often emits a human-formatted "Label: value" summary.
  const KNOWN_KEYS = ["name", "model", "container", "description", "runtime", "builder"];
  const hasKnownFields = !!(doc && Object.keys(doc).some((k) => KNOWN_KEYS.includes(k.toLowerCase())));

  const lineRows: { label: string; value: string }[] = useMemo(() => {
    if (text == null || doc) return [];
    const rows: { label: string; value: string }[] = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const m = rawLine.match(/^\s{0,2}([A-Za-z][A-Za-z0-9 _/-]{1,40}):[ \t]+(.+)$/);
      if (m) rows.push({ label: m[1].trim(), value: m[2].trim() });
    }
    return rows;
  }, [text, doc]);

  const flatRows: { label: string; value: string }[] = useMemo(() => {
    if (!doc || hasKnownFields) return [];
    return Object.entries(doc)
      .filter(([, v]) => v !== null && typeof v !== "object")
      .map(([label, value]) => ({ label, value: str(value) }));
  }, [doc, hasKnownFields]);

  // ---- Primary (parsed summary) layout -------------------------------------
  const sourceLabel = parsed
    ? parsed.fields.maintainer || registryPrefix(name) || null
    : typeof metadata.maintainer === "string" && metadata.maintainer.length > 0
      ? `${str(doc?.builder) || name}${metadata.maintainer ? ` · ${metadata.maintainer}` : ""}`
      : str(doc?.builder) || null;

  const baseRows: { label: string; value?: string | null; wide?: boolean }[] = parsed
    ? [
        { label: "Recipe name", value: parsed.fields.name || name },
        { label: "Model", value: parsed.fields.model },
        { label: "Container", value: parsed.fields.container },
        { label: "Runtime", value: parsed.fields.runtime },
        { label: "Nodes", value: parsed.fields.nodes },
        {
          label: "Description",
          value: parsed.fields.description,
          wide: true,
        },
      ]
    : [
        { label: "Recipe name", value: str(doc?.name) || name },
        { label: "Model", value: str(doc?.model) },
        { label: "Model revision (GIT_SHA)", value: str(doc?.model_revision) },
        { label: "Container", value: str(doc?.container) },
        {
          label: "Description",
          value: str(doc?.description) || (typeof metadata.description === "string" ? metadata.description : ""),
          wide: true,
        },
        { label: "Serve port", value: defaults.port != null ? String(defaults.port) : "" },
      ];

  const defaultEntries: [string, string][] = parsed
    ? Object.entries(parsed.defaults)
    : Object.entries(defaults).map(([k, v]) => [k, str(v)]);

  const advancedDocRows: { label: string; value?: string | null }[] = doc && !parsed
    ? [
        { label: "Max model len", value: defaults.max_model_len != null ? String(defaults.max_model_len) : "" },
        { label: "Tensor parallel", value: defaults.tensor_parallel != null ? String(defaults.tensor_parallel) : "" },
        { label: "Pipeline parallel", value: defaults.pipeline_parallel != null ? String(defaults.pipeline_parallel) : "" },
        {
          label: "GPU memory utilization",
          value: defaults.gpu_memory_utilization != null ? String(defaults.gpu_memory_utilization) : "",
        },
        { label: "Max num seqs", value: defaults.max_num_seqs != null ? String(defaults.max_num_seqs) : "" },
        { label: "Runtime", value: str(doc?.runtime) },
      ]
    : [];

  const vramEntries: [string, string][] = parsed ? Object.entries(parsed.vram) : [];

  // ---- Fallback (unrecognized) rows ----------------------------------------
  const showDocGrid = !!(doc && hasKnownFields);
  const genericRows: { label: string; value: string }[] = lineRows.length > 0 ? lineRows : flatRows;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <Dialog.Content title={title ?? name} size="xl" description="sparkrun recipe show — read-only">
        <Dialog.Body>
          {loading && !text ? (
            <div className="flex items-center gap-2 text-sm text-zinc-500">
              <Loader2 size={14} className="animate-spin" /> loading…
            </div>
          ) : error ? (
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          ) : text ? (
            <>
              {parsed || showDocGrid ? (
                <>
                  {sourceLabel && <Row label="Source builder repo" value={sourceLabel} wide />}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {baseRows.map((row) => (
                      <Row key={row.label} label={row.label} value={row.value} wide={row.wide} />
                    ))}
                  </div>
                </>
              ) : genericRows.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {genericRows.map((row, i) => (
                    <Row key={`${row.label}-${i}`} label={row.label} value={row.value} />
                  ))}
                </div>
              ) : (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Recipe could not be parsed as structured fields — showing raw content below.
                </p>
              )}

              <Button size="sm" type="button" onClick={() => setAdvanced((a) => !a)}>
                {advanced ? "Hide advanced details" : "Show advanced details"}
              </Button>

              {advanced && (
                <>
                  {(defaultEntries.length > 0 || advancedDocRows.length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {parsed
                        ? defaultEntries.map(([label, value]) => (
                            <Row key={label} label={label} value={value} />
                          ))
                        : advancedDocRows.map((row) => (
                            <Row key={row.label} label={row.label} value={row.value} />
                          ))}
                    </div>
                  )}

                  {parsed ? (
                    <>
                      <EnvList env={parsed.env} />
                      {parsed.command && <CommandBlock command={parsed.command} />}
                      {vramEntries.length > 0 && (
                        <div className="rounded-md border border-zinc-200 dark:border-zinc-800 p-3">
                          <div className="mb-1 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                            VRAM Estimation
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {vramEntries.map(([label, value]) => (
                              <Row key={label} label={label} value={value} />
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    envRows.length > 0 && (
                      <EnvList env={Object.fromEntries(envRows.map((r) => [r.key, r.value]))} />
                    )
                  )}

                  <YamlEditor value={text} readOnly className="max-h-[40vh]" />
                </>
              )}
            </>
          ) : null}
        </Dialog.Body>
        <Dialog.Footer>
          <Dialog.Close
            render={
              <Button variant="ghost" type="button">
                Close
              </Button>
            }
          />
          {running ? <Badge tone="green">already running</Badge> : null}
        </Dialog.Footer>
      </Dialog.Content>
    </Dialog>
  );
}
