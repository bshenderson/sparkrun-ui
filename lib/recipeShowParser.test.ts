import { describe, expect, it } from "vitest";
import { parseRecipeShow, registryPrefix } from "./recipeShowParser";

// Trimmed-but-faithful `sparkrun recipe show` output for the h48 workload. The
// real text is NOT valid YAML (name starts with the reserved "@"), so this is
// exactly the shape the old line-regex fallback had to scrape.
const H48 = [
  "Name:         @homelab/h48-v54-shared-v1",
  "Description:  myllmbox's vLLM 0.30 build serving the hibrid48 export on one DGX Spark",
  "Runtime:      vllm-distributed",
  "Model:        myllmbox/Qwen3.8-Flash-Next-hibrid48",
  "Container:    sha256:67f00fec76da86e3b4857076e3adb126fb5c6eecbafdbdf6e74ee76b5b3fb61c",
  "Nodes:        1 - 1",
  "",
  "Defaults:",
  "  host: 0.0.0.0",
  "  max_model_len: 262144",
  "  max_num_batched_tokens: 8192",
  "  max_num_seqs: 16",
  "  port: 8000",
  "  tensor_parallel: 1",
  "",
  "Environment:",
  "  FLASHINFER_CUDA_ARCH_LIST=12.1a",
  "  HF_HUB_OFFLINE=1",
  "  PYTORCH_CUDA_ALLOC_CONF=",
  "",
  "Command:",
  "  mkdir -p /cache/runtime/mbx && \\",
  "  vllm serve myllmbox/Qwen3.8-Flash-Next-hibrid48 --revision e316057ddc794cbf76c3ef28bfd1c7b62b20128c \\",
  "    --host {host} \\",
  "    --port {port}",
].join("\n");

describe("parseRecipeShow", () => {
  it("recognizes the human summary and extracts header fields", () => {
    const r = parseRecipeShow(H48);
    expect(r).not.toBeNull();
    expect(r!.fields.name).toBe("@homelab/h48-v54-shared-v1");
    expect(r!.fields.model).toBe("myllmbox/Qwen3.8-Flash-Next-hibrid48");
    expect(r!.fields.container).toBe(
      "sha256:67f00fec76da86e3b4857076e3adb126fb5c6eecbafdbdf6e74ee76b5b3fb61c",
    );
    expect(r!.fields.runtime).toBe("vllm-distributed");
    expect(r!.fields.nodes).toBe("1 - 1");
    expect(r!.fields.description).toContain("hibrid48 export");
  });

  it("collects the Defaults block as key/value pairs", () => {
    const r = parseRecipeShow(H48)!;
    expect(r.defaults.max_model_len).toBe("262144");
    expect(r.defaults.tensor_parallel).toBe("1");
    expect(r.defaults.port).toBe("8000");
    expect(r.defaults.host).toBe("0.0.0.0");
  });

  it("collects the Environment block (KEY=VALUE, including empty values)", () => {
    const r = parseRecipeShow(H48)!;
    expect(r.env.FLASHINFER_CUDA_ARCH_LIST).toBe("12.1a");
    expect(r.env.HF_HUB_OFFLINE).toBe("1");
    expect(r.env.PYTORCH_CUDA_ALLOC_CONF).toBe("");
  });

  it("captures the Command block and strips line-continuation backslashes", () => {
    const r = parseRecipeShow(H48)!;
    expect(r.command).toBeDefined();
    expect(r.command).toContain("mkdir -p /cache/runtime/mbx &&");
    expect(r.command).toContain("--port {port}");
    // Continuation backslashes are stripped so the text reads cleanly.
    expect(r.command).not.toMatch(/\\$/m);
  });

  it("captures a VRAM Estimation section when present", () => {
    const withVram = [
      "Name:         @official/minimax-m2.7-nvfp4-vllm",
      "Description:  MiniMax-M2.7 NVFP4 (NVIDIA quant)",
      "Runtime:      vllm-distributed",
      "Model:        nvidia/MiniMax-M2.7-NVFP4",
      "Container:    ghcr.io/spark-arena/dgx-vllm-eugr-nightly:latest",
      "Nodes:        2 - unlimited",
      "",
      "Defaults:",
      "  tensor_parallel: 2",
      "",
      "Warning: You are sending unauthenticated requests to the HF Hub.",
      "",
      "VRAM Estimation:",
      "  Model weights:    221.80 GiB",
      "  Tensor parallel:  2",
      "  Per-GPU total:    110.90 GiB",
      "  Memory fit:       UNKNOWN (target capacity unknown)",
    ].join("\n");
    const r = parseRecipeShow(withVram)!;
    expect(r.vram["Model weights"]).toBe("221.80 GiB");
    expect(r.vram["Tensor parallel"]).toBe("2");
  });

  it("treats a following bare prose line as a description continuation", () => {
    const multiLineDesc = [
      "Name:         @atlas/qwen3.8-27b-nvfp4",
      "Description:  First line of a wrapped description.",
      "Continued on the next line without its own label.",
      "",
      "Runtime:      atlas",
      "Model:        nvidia/Qwen3.8-27B-NVFP4",
    ].join("\n");
    const r = parseRecipeShow(multiLineDesc)!;
    expect(r.fields.description).toBe(
      "First line of a wrapped description. Continued on the next line without its own label.",
    );
  });

  it("returns null for arbitrary text with no recognizable identity", () => {
    expect(parseRecipeShow("")).toBeNull();
    expect(parseRecipeShow("just some prose\nwith no labels at all")).toBeNull();
  });

  it("recognizes a raw-YAML recipe (lowercase keys) too, so callers can prefer it", () => {
    const rawYaml = [
      "name: @homelab/some-recipe",
      "model: local/Qwen3.8-NVFP4",
      "runtime: vllm-distributed",
      "container: sha256:abc123",
      "",
      "defaults:",
      "  port: 8000",
      "  max_model_len: 32768",
    ].join("\n");
    const r = parseRecipeShow(rawYaml)!;
    expect(r.fields.name).toBe("@homelab/some-recipe");
    expect(r.defaults.port).toBe("8000");
  });
});

describe("registryPrefix", () => {
  it("extracts the registry from an @registry/name id", () => {
    expect(registryPrefix("@homelab/h48-v54-shared-v1")).toBe("homelab");
    expect(registryPrefix("@atlas/qwen3.8-27b-nvfp4")).toBe("atlas");
  });
  it("returns null for non-prefixed names", () => {
    expect(registryPrefix("plain-name")).toBeNull();
  });
});
