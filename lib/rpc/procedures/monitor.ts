import { os, eventIterator } from "@orpc/server";
import { z } from "zod";
import { streamSparkrunNdjson } from "@/lib/sparkrun";

const HostMetricsSchema = z
  .object({
    hostname: z.string().optional(),
    uptime_sec: z.string().optional(),
    cpu_usage_pct: z.string().optional(),
    cpu_temp_c: z.string().optional(),
    cpu_load_1m: z.string().optional(),
    mem_total_mb: z.string().optional(),
    mem_used_mb: z.string().optional(),
    mem_used_pct: z.string().optional(),
    gpu_name: z.string().optional(),
    gpu_util_pct: z.string().optional(),
    gpu_mem_used_mb: z.string().optional(),
    gpu_mem_total_mb: z.string().optional(),
    gpu_temp_c: z.string().optional(),
    gpu_power_w: z.string().optional(),
    gpu_power_limit_w: z.string().optional(),
    sparkrun_jobs: z.string().optional(),
    sparkrun_job_names: z.string().optional(),
  })
  .loose();

const TickSchema = z.object({
  timestamp: z.number(),
  hosts: z.record(z.string(), HostMetricsSchema),
});

const ModernHostSchema = z
  .object({
    host: z.string().optional(),
    error: z.unknown().optional(),
    sample: HostMetricsSchema.optional(),
  })
  .loose();

const ModernTickSchema = z.object({
  timestamp: z.number(),
  hosts: z.array(ModernHostSchema),
});

export const stream = os
  .input(
    z
      .object({
        cluster: z.string().optional(),
        hosts: z.array(z.string()).optional(),
        intervalSec: z.number().int().min(1).max(30).default(2),
      })
      .optional(),
  )
  .output(eventIterator(TickSchema))
  .handler(async function* ({ input, signal }) {
    const args = ["cluster", "monitor", "--json", "--interval", String(input?.intervalSec ?? 2)];
    if (input?.cluster) args.push("--cluster", input.cluster);
    else if (input?.hosts?.length) args.push("--hosts", input.hosts.join(","));
    for await (const obj of streamSparkrunNdjson<unknown>(args, { signal })) {
      if (signal?.aborted) break;
      const modern = ModernTickSchema.safeParse(obj);
      if (modern.success) {
        const hosts: Record<string, z.infer<typeof HostMetricsSchema>> = {};
        for (const item of modern.data.hosts) {
          const sample = item.sample ?? {};
          const key = item.host || sample.hostname || "unknown";
          hosts[key] = { ...sample, ...(sample.hostname ? {} : { hostname: key }) };
        }
        yield { timestamp: modern.data.timestamp, hosts };
        continue;
      }
      const legacy = TickSchema.safeParse(obj);
      if (legacy.success) yield legacy.data;
    }
  });
