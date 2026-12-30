import { os, eventIterator } from "@orpc/server";
import { z } from "zod";
import { READ_ONLY_MESSAGE } from "@/lib/readonly";

const UpdateEventSchema = z.object({
  line: z.string(),
  done: z.boolean().optional(),
});

export const stream = os.output(eventIterator(UpdateEventSchema)).handler(async function* () {
  yield { line: `${READ_ONLY_MESSAGE}: update is disabled`, done: true };
});
