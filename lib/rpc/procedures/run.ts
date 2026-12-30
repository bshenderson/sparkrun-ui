import { os, eventIterator } from "@orpc/server";
import { z } from "zod";
import { READ_ONLY_MESSAGE, readOnlyForbidden } from "@/lib/readonly";

const StartInputSchema = z.object({
  yaml: z.string(),
  draftId: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  hosts: z.array(z.string()).optional(),
  cluster: z.string().optional(),
  tp: z.number().int().min(1).optional(),
  recipeName: z.string().optional(),
});

const LaunchEventSchema = z.object({
  line: z.string(),
  done: z.boolean().optional(),
  ok: z.boolean().optional(),
  draftPath: z.string().optional(),
  error: z.string().optional(),
});

export const start = os
  .input(StartInputSchema)
  .output(z.object({ ok: z.literal(true), draftPath: z.string() }))
  .handler(async () => {
    readOnlyForbidden();
  });

export const startStream = os
  .input(StartInputSchema)
  .output(eventIterator(LaunchEventSchema))
  .handler(async function* () {
    yield { line: "", done: true, ok: false, error: READ_ONLY_MESSAGE };
  });
