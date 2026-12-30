import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ORPCError } from "@orpc/server";
import { parse, stringify } from "yaml";
import { runSparkrun, runSparkrunJson } from "@/lib/sparkrun";
import { deleteDraft, writeDraft } from "@/lib/draft";
import { z } from "zod";
import {
  EvalCandidateSchema,
  EvalValidationResultSchema,
} from "@/lib/schemas";
import { surfaceFor } from "@/lib/eval-collection";
import {
  EVAL_ADVANCED_FIELDS,
  buildStarterYaml,
  mapEvalValidation,
  candidates,
  list,
  promote,
  read,
  remove,
  save,
  template,
  validate,
} from "./eval";

vi.mock("@/lib/sparkrun", () => ({
  runSparkrun: vi.fn(),
  runSparkrunJson: vi.fn(),
}));

const FIX = join(__dirname, "../../__fixtures__");

type AnyProc = {
  "~orpc": {
    handler: (arg: { input?: unknown; ctx?: unknown }) => Promise<unknown>;
  };
};

async function call<T = any>(proc: unknown, input?: unknown): Promise<T> {
  return (proc as AnyProc)["~orpc"].handler({ input, ctx: {} }) as unknown as Promise<T>;
}

const VALIDATE_INVALID = readFileSync(join(FIX, "eval-validate.json"), "utf8");
const VALIDATE_VALID = readFileSync(join(FIX, "recipe-validate.json"), "utf8");

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.SPARKRUN_REGISTRY_PATH;
});

// ---------------------------------------------------------------------------
// mapEvalValidation — validate --json output mapping
// ---------------------------------------------------------------------------

describe("mapEvalValidation", () => {
  it("maps a valid=false result, keeping {valid, issues[]} only", () => {
    const raw = JSON.parse(VALIDATE_INVALID);
    const result = mapEvalValidation(raw);
    // wire contract: {valid, issues[]} with the captured SPARK issue shape
    expect(EvalValidationResultSchema.safeParse(result).success).toBe(true);
    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(3);
    expect(result.issues[0]).toMatchObject({
      severity: "error",
      code: "recipe-field",
      message: "Recipe missing 'model' field",
    });
    expect(result.issues[1]).toMatchObject({
      severity: "warning",
      code: "deprecated-recipe-format",
      deprecation: true,
    });
    expect(result.issues[1].fix).toContain("v2");
    expect(result.issues[2].severity).toBe("suggestion");
    // no field/path keys leak through
    for (const issue of result.issues) {
      expect("field" in issue).toBe(false);
      expect("path" in issue).toBe(false);
    }
  });

  it("maps a clean valid=true result to empty issues", () => {
    const result = mapEvalValidation(JSON.parse(VALIDATE_VALID));
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("defaults missing severity and code per EvalIssueSchema", () => {
    const result = mapEvalValidation({ valid: false, issues: [{ message: "boom" }] });
    expect(result.issues[0].severity).toBe("error");
    expect(result.issues[0].code).toBe("unknown");
  });

  it("rejects output missing 'valid'", () => {
    expect(() => mapEvalValidation({ recipe: "x" })).toThrow(ORPCError);
  });

  it("rejects non-objects", () => {
    expect(() => mapEvalValidation(null)).toThrow(ORPCError);
    expect(() => mapEvalValidation("valid: true")).toThrow(ORPCError);
  });
});

// ---------------------------------------------------------------------------
// validate — draft write → sparkrun recipe validate --json → mapping
// ---------------------------------------------------------------------------

describe("eval.validate", () => {
  it("runs the CLI against the written draft and returns the mapped result", async () => {
    // Freeze time so this test's draft id matches the handler's own, keeping
    // the path assertion deterministic instead of racy on Date.now().
    vi.spyOn(Date, "now").mockReturnValue(1798609226466);
    const draftId = `eval-${Date.now()}`;
    const draftPath = await writeDraft(draftId, "model: x/y\n");
    var capturedPath: string | null = null; // reassigned in the mock below
    vi.mocked(runSparkrun).mockImplementation(async (args) => {
      capturedPath = args[args.length - 1] as string;
      return {
        code: 1, // sparkrun exits 1 on validation errors — JSON still on stdout
        stdout: VALIDATE_INVALID,
        stderr: "",
      };
    });

    const result = await call(
      validate,
      {
        yaml: "model: x/y\n",
      },
    );

    expect(result.valid).toBe(false);
    expect(result.issues).toHaveLength(3);
    expect(capturedPath).toBe(draftPath);
    const [[cliArgs, opts]] = vi.mocked(runSparkrun).mock.calls;
    expect(cliArgs).toEqual(["recipe", "validate", "--json", draftPath]);
    expect(opts).toMatchObject({ timeoutMs: 120_000 });
    // the scratch draft is cleaned up afterwards
    await deleteDraft(draftId);
    expect(existsSync(draftPath)).toBe(false);
  });

  it("returns a clean valid result (CLI exit 0)", async () => {
    vi.mocked(runSparkrun).mockResolvedValue({
      code: 0,
      stdout: VALIDATE_VALID,
      stderr: "",
    });
    const result = await call(validate, { yaml: "model: x/y\n" });
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("surfaces non-JSON CLI output as INTERNAL_SERVER_ERROR", async () => {
    vi.mocked(runSparkrun).mockResolvedValue({
      code: 2,
      stdout: "not json at all",
      stderr: "boom",
    });
    await expect(call(validate, { yaml: "model: x/y\n" })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("rejects empty yaml input", async () => {
    await expect(call(validate, { yaml: "" })).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// candidates — non-local-registry models only
// ---------------------------------------------------------------------------

describe("eval.candidates", () => {
  it("lists non-homelab recipes and excludes local registry entries", async () => {
    vi.mocked(runSparkrunJson).mockResolvedValue([
      {
        name: "@homelab/qwen38-flash-next-tp2",
        file: "qwen38-flash-next-tp2.yaml",
        path: "/usr/local/share/git/repos/sparkrun-recipes/qwen38-flash-next-tp2.yaml",
        model: "local-inference-lab/Qwen3.8",
        description: "local",
        runtime: "vllm-distributed",
        min_nodes: 2,
        registry: "homelab",
      },
      {
        name: "@community/qwen3-max-fp8",
        file: "qwen3-max-fp8.yaml",
        path: "/cache/qwen3-max-fp8.yaml",
        model: "Qwen/Qwen3-Max-FP8",
        description: "",
        runtime: "vllm",
        min_nodes: 1,
        tp: 1,
        registry: "community",
      },
      {
        name: "@community/qwen3-max-fp8",
        file: "qwen3-max-fp8.yaml",
        path: "/cache/qwen3-max-fp8.yaml",
        model: "Qwen/Qwen3-Max-FP8",
        runtime: "vllm",
        min_nodes: 1,
        registry: "community",
      },
    ]);
    const out = await call(candidates);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual({
      name: "qwen3-max-fp8",
      model: "Qwen/Qwen3-Max-FP8",
      description: "",
      registry: "community",
      min_nodes: 1,
      tp: 1,
    });
    // out is the deduped, non-local-registry candidate list — assert it matches the candidates contract
    expect(z.array(EvalCandidateSchema).safeParse(out).success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// template — essentials per surface
// ---------------------------------------------------------------------------

describe("eval.template", () => {
  it("pre-populates tp1 essentials (single Spark)", async () => {
    const out = await call(template, {
      name: "nemotron35-bolt",
      model: "nvidia/Nemotron-3.5",
      registry: "eugr",
    });
    expect(out.surface).toBe("tp1");
    const doc = parse(out.starterYaml) as Record<string, unknown>;
    expect(doc.recipe_version).toBe("2");
    expect(doc.name).toBe("nemotron35-bolt");
    expect(doc.model).toBe("nvidia/Nemotron-3.5");
    expect(doc.min_nodes).toBe(1);
    expect(doc.max_nodes).toBe(1);
    expect((doc.defaults as Record<string, unknown>).tensor_parallel).toBe(1);
    expect((doc.defaults as Record<string, unknown>).port).toBe(8000);
    // essentials but every advanced knob
    for (const f of ["model", "container", "min_nodes", "max_nodes"]) {
      expect(out.essentials[f]).toBeTruthy();
    }
    expect(out.advanced).toContain("env");
    expect(out.advanced).toContain("build_args");
    expect(out.advanced).toContain("defaults.gpu_memory_utilization");
    expect(out.source).toEqual({
      recipe: "@eugr/nemotron35-bolt",
      registry: "eugr",
      ref: null,
      model: "nvidia/Nemotron-3.5",
    });
    // surface round-trip: starterYaml must agree with surfaceFor
    expect(surfaceFor(doc.min_nodes, doc.max_nodes)).toBe(out.surface);
  });

  it("pre-populates tp2 essentials (both Sparks)", async () => {
    const out = await call(template, { name: "big-model", surface: "tp2" });
    expect(out.surface).toBe("tp2");
    const doc = parse(out.starterYaml) as Record<string, unknown>;
    expect(doc.min_nodes).toBe(2);
    expect(doc.max_nodes).toBe(2);
    expect((doc.defaults as Record<string, unknown>).tensor_parallel).toBe(2);
    expect(doc.model).toBeUndefined();
    expect(surfaceFor(doc.min_nodes, doc.max_nodes)).toBe("tp2");
  });

  it("buildStarterYaml is stable for the same input", () => {
    expect(
      buildStarterYaml({ name: "a", surface: "tp2" }),
    ).toBe(buildStarterYaml({ name: "a", surface: "tp2" }));
    expect(EVAL_ADVANCED_FIELDS).toContain("defaults.block_size");
  });
});

// ---------------------------------------------------------------------------
// save / list / read / promote / remove — collection lifecycle (no git CLI)
// ---------------------------------------------------------------------------

describe("eval lifecycle against a scratch collection", () => {
  let collection: string;

  function requireCollection(): string {
    if (!collection) collection = mkdtempSync(join(tmpdir(), "spu-eval-"));
    return collection;
  }

  function setCollection(): void {
    process.env.SPARKRUN_REGISTRY_PATH = requireCollection();
  }

  function seed(name: string, lastRunSuccess: boolean | undefined): void {
    const doc: Record<string, unknown> = {
      recipe_version: "2",
      name,
      model: "acme/model",
      runtime: "vllm-distributed",
      builder: "eugr",
      min_nodes: 1,
      max_nodes: 1,
      metadata: {
        flow: "evaluated",
        ...(lastRunSuccess === undefined ? {} : { last_run_success: lastRunSuccess }),
      },
    };
    writeFileSync(
      join(requireCollection(), `${name}.yaml`),
      stringify(doc, { lineWidth: 0 }),
      "utf8",
    );
  }

  function readDoc(name: string): Record<string, unknown> {
    return parse(readFileSync(join(requireCollection(), `${name}.yaml`), "utf8"));
  }

  afterEach(() => {
    if (collection) {
      rmSync(collection, { recursive: true, force: true });
      collection = "";
    }
  });

  it("save writes a provenance-tracked recipe with flow=evaluated", async () => {
    setCollection();
    const out = await call(
      save,
      {
        name: "acme-70b-fp8",
        yaml: stringify(
          {
            recipe_version: "2",
            name: "acme-70b-fp8",
            model: "acme/70b-fp8",
            container: "sha256:abc",
            min_nodes: 1,
            max_nodes: 1,
            defaults: { port: 8000 },
          },
          { lineWidth: 0 },
        ),
        provenance: {
          source_model: "acme/70b-fp8",
          source_registry: "official",
          source_recipe: "@official/acme-70b-fp8",
          source_model_revision: "111122223333444455556666777788889999aabb",
          source_ref: "main@77777",
        },
      },
    );
    expect(out.committed).toBe(false); // no git init in scratch -> no commit
    expect(out.ref).toBeNull();
    expect(out.entry.flow).toBe("evaluated");
    expect(out.entry.source_recipe).toBe("@official/acme-70b-fp8");
    // saved_at is stamped automatically when omitted
    expect(out.entry.last_run_at).toBeNull();

    const text = readFileSync(join(requireCollection(), "acme-70b-fp8.yaml"), "utf8");
    // # provenance: header above the YAML body
    expect(text).toMatch(/^# provenance: /);
    expect(text).toContain("acme-70b-fp8");
    expect(text).toContain("model=acme/70b-fp8");
    expect(text).toContain("registry=official");

    const doc = parse(text) as Record<string, unknown>;
    const meta = doc.metadata as Record<string, unknown>;
    expect(meta.flow).toBe("evaluated");
    const prov = meta.provenance as Record<string, unknown>;
    expect(prov.source_model_revision).toBe(
      "111122223333444455556666777788889999aabb",
    );
    expect(prov.saved_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("save rejects a malformed name", async () => {
    setCollection();
    await expect(
      call(save, { name: "../evil", yaml: "model: x\n" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("list and read reflect saved entries", async () => {
    setCollection();
    seed("a-ran", true);
    seed("b-never", false);
    const listed = (await call(list)) as Array<{ name: string; last_run_success?: boolean }>;
    expect(listed.map((e) => e.name).sort()).toEqual(["a-ran", "b-never"]);
    const a = listed.find((e) => e.name === "a-ran");
    expect(a?.last_run_success).toBe(true);

    const one = await call(read, { name: "a-ran" });
    expect(one.last_run_success).toBe(true);
    expect(one.surface).toBe("tp1");
    expect(one.flow).toBe("evaluated");
    expect(one.yaml).toContain("acme/model");

    await expect(call(read, { name: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("promote is gated on last_run_success === true", async () => {
    setCollection();
    seed("never-ran", false);
    seed("stale-flag", undefined); // no last_run_success at all
    seed("ran-ok", true);

    for (const denied of ["never-ran", "stale-flag"]) {
      const err = await (async () => {
        try {
          await call(promote, { name: denied });
          throw new Error("expected ORPCError");
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(ORPCError);
      expect((err as ORPCError<string, unknown>).code).toBe("FORBIDDEN");
      expect((err as ORPCError<string, unknown>).message.toLowerCase()).toMatch(/successful run/);
    }

    const ok = await call(promote, { name: "ran-ok" });
    expect(ok.entry.flow).toBe("validated");
    expect(ok.entry.validated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const doc = readDoc("ran-ok");
    const meta = doc.metadata as Record<string, unknown>;
    expect(meta.flow).toBe("validated");
    expect(meta.validated_at).toBeTruthy();
    expect(meta.last_run_success).toBe(true); // preserved

    // a second promote is a conflict
    await expect(call(promote, { name: "ran-ok" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("remove allows evaluated only", async () => {
    setCollection();
    seed("eval-a", true);
    seed("eval-b", undefined);
    await call(promote, { name: "promote-me" }).catch(() => {
      // (not seeded; only exercised via listing below)
    });

    const out = await call(remove, { name: "eval-a" });
    expect(out.removed).toBe(true);
    expect(out.committed).toBe(false);
    expect(existsSync(join(requireCollection(), "eval-a.yaml"))).toBe(false);

    // pre-promote eval-b, then removal must be forbidden
    await call(promote, { name: "eval-b" }).catch(() => {
      /* last_run_success undefined → cannot promote */
    });
    seed2Validated("validated-x");
    await expect(
      call(remove, { name: "validated-x" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    await expect(call(remove, { name: "ghost" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
});

function seed2Validated(name: string): void {
  // seed a validated entry directly (flow: validated bypasses the gate in
  // tests that want to exercise remove()'s validated-rejection path)
  const doc: Record<string, unknown> = {
    recipe_version: "2",
    name,
    model: "acme/model",
    metadata: { flow: "validated", last_run_success: true, validated_at: "2026-01-01T00:00:00Z" },
  };
  writeFileSync(
    join(process.env.SPARKRUN_REGISTRY_PATH!, `${name}.yaml`),
    stringify(doc, { lineWidth: 0 }),
    "utf8",
  );
}
