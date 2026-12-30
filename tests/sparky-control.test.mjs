import assert from "node:assert/strict";
import test from "node:test";

import {
  ALLOWED_RECIPES,
  VALIDATED_RECIPE_GROUPS,
  ControlError,
  isAdminGroups,
  planSparkyCommand,
} from "../lib/sparky-control.mjs";

test("validated recipe start/stop commands are allowed and call sparky-mode", () => {
  const start = planSparkyCommand({
    action: "start",
    recipe: "h48-v54-shared-v1",
  });
  assert.deepEqual(start.args.slice(-3), [
    "/home/barry/.local/bin/sparky-mode",
    "start",
    "h48-v54-shared-v1",
  ]);
  assert.equal(start.args[0], "ssh");

  const stop = planSparkyCommand({
    action: "stop",
    recipe: "qwen38-flash-next-tp2",
  });
  assert.deepEqual(stop.args.slice(-3), [
    "/home/barry/.local/bin/sparky-mode",
    "stop",
    "qwen38-flash-next-tp2",
  ]);

  const jabber2Start = planSparkyCommand({
    action: "start",
    recipe: "qwen38-flash-next-h48-v54-jabber2-tp1",
  });
  assert.deepEqual(jabber2Start.args.slice(-3), [
    "/home/barry/.local/bin/sparky-mode",
    "start",
    "qwen38-flash-next-h48-v54-jabber2-tp1",
  ]);
});

test("validated recipes are grouped into three placement panels", () => {
  assert.deepEqual(
    VALIDATED_RECIPE_GROUPS.map((group) => group.label),
    ["Jabber1+Jabber2 - TP2", "Jabber1 - TP1", "Jabber2 - TP1"],
  );
  assert.deepEqual(
    VALIDATED_RECIPE_GROUPS.map((group) => [...group.recipes]),
    [
      ["qwen38-flash-next-tp2", "minimax-m25-tp2", "gemma4-26b-tp2", "deepseek1214-tp2"],
      ["h48-v54-shared-v1"],
      ["nemotron35-bolt-tp1", "qwen38-flash-next-h48-v54-jabber2-tp1"],
    ],
  );
  const flattened = VALIDATED_RECIPE_GROUPS.flatMap((group) => [...group.recipes]);
  assert.deepEqual([...ALLOWED_RECIPES], flattened);
  assert.equal(new Set(flattened).size, flattened.length);
});

test("every validated recipe is allowed", () => {
  for (const recipe of ALLOWED_RECIPES) {
    const plan = planSparkyCommand({ action: "start", recipe });
    assert.equal(plan.recipe, recipe);
  }
});

test("non-validated recipe action is rejected", () => {
  assert.throws(
    () => planSparkyCommand({ action: "start", recipe: "qwen38-flash-next-tp1" }),
    (err) => err instanceof ControlError && err.status === 403 && err.code === "recipe_not_allowed",
  );
  assert.throws(
    () => planSparkyCommand({ action: "stop", recipe: "gpt-oss-120b" }),
    (err) => err instanceof ControlError && err.status === 403,
  );
});

test("arbitrary container action is rejected", () => {
  assert.throws(
    () => planSparkyCommand({ action: "stop-container", container: "abc123" }),
    (err) => err instanceof ControlError && err.status === 400 && err.code === "action_not_allowed",
  );
  assert.throws(
    () => planSparkyCommand({ action: "stop", recipe: "h48-v54-shared-v1", container: "abc123" }),
    (err) => err instanceof ControlError && err.status === 400 && err.code === "invalid_request",
  );
  assert.throws(
    () =>
      planSparkyCommand({
        action: "start",
        recipe: "h48-v54-shared-v1; docker rm -f sparkrun-ui",
      }),
    (err) => err instanceof ControlError && err.status === 403,
  );
});

test("status needs no recipe and rejects a recipe", () => {
  const status = planSparkyCommand({ action: "status" });
  assert.deepEqual(status.args.slice(-2), [
    "/home/barry/.local/bin/sparky-mode",
    "status",
  ]);
  assert.throws(
    () => planSparkyCommand({ action: "status", recipe: "h48-v54-shared-v1" }),
    (err) => err instanceof ControlError && err.status === 400,
  );
});

test("only the homelab-admins group is an admin header", () => {
  assert.equal(isAdminGroups("homelab-admins"), true);
  assert.equal(isAdminGroups("homelab-operators, homelab-admins"), true);
  assert.equal(isAdminGroups("homelab-operators"), false);
  assert.equal(isAdminGroups(null), false);
});
