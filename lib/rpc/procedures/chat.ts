import { os, eventIterator } from "@orpc/server";
import { ORPCError } from "@orpc/server";
import { readOnlyForbidden } from "@/lib/readonly";
import { z } from "zod";
import { runSparkrunJson } from "@/lib/sparkrun";
import { ClusterStatusSchema } from "@/lib/schemas";

const ChatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

const CHAT_INPUT = z.object({
  clusterId: z.string(),
  messages: z.array(ChatMessageSchema),
  model: z.string().optional(),
});

export const stream = os
  .input(CHAT_INPUT)
  .output(eventIterator(z.string()))
  .handler(async function* () {
    readOnlyForbidden();
  });

export async function fetchServedModel(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const res = await fetch(`${baseUrl}/v1/models`, { signal });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (
      data &&
      typeof data === "object" &&
      "data" in data &&
      Array.isArray((data as { data: unknown[] }).data)
    ) {
      const first = (data as { data: Array<{ id?: unknown }> }).data[0];
      if (first && typeof first.id === "string") return first.id;
    }
    return null;
  } catch {
    return null;
  }
}
