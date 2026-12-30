import type { Workload } from "./schemas";

function parseTensorParallel(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function findInObject(value: unknown, depth = 0): number | undefined {
  if (depth > 5 || !value || typeof value !== "object") return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findInObject(item, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const obj = value as Record<string, unknown>;
  for (const key of ["tensor_parallel", "tp"]) {
    const found = parseTensorParallel(obj[key]);
    if (found !== undefined) return found;
  }
  for (const nested of Object.values(obj)) {
    const found = findInObject(nested, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function workloadHostLabel(workload: Workload): string | null {
  const hosts = workload.meta.hosts?.filter((host) => Boolean(host?.trim())) ?? [];
  if (hosts.length > 0) return [...new Set(hosts)].join("+");
  return workload.host?.trim() || null;
}

export function workloadTensorParallel(workload: Workload): number | undefined {
  const direct = parseTensorParallel(workload.meta.tensor_parallel);
  if (direct !== undefined) return direct;
  const fromState = findInObject(workload.meta.recipe_state);
  if (fromState !== undefined) return fromState;
  const hosts = workload.meta.hosts?.filter(Boolean) ?? [];
  if (hosts.length > 1) return 2;
  return 1;
}

export function formatWorkloadTitle(workload: Workload): string {
  const base = workload.meta.model || workload.meta.recipe || workload.cluster_id;
  const host = workloadHostLabel(workload);
  const tp = workloadTensorParallel(workload);
  if (host) return `${base} - ${host}${tp !== undefined ? ` TP${tp}` : ""}`;
  if (tp !== undefined) return `${base} - TP${tp}`;
  return base;
}
