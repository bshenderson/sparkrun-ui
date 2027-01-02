import { expect, it } from "vitest";
import { parse } from "yaml";
import { withMetadata } from "./eval-collection";

it("keeps the chosen trial host through save and first successful start", () => {
  const saved = withMetadata("metadata:\n  preferred_host: jabber1\n", { flow: "evaluated" });
  const started = withMetadata(saved, { lastRunSuccess: true });
  expect(parse(started).metadata).toMatchObject({
    flow: "evaluated",
    preferred_host: "jabber1",
    last_run_success: true,
  });
});
