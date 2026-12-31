export const ADMIN_GROUP = "homelab-admins";

// Validated Spark recipes are grouped by node and tensor-parallel placement
// for the admin panel. Every start/stop request is translated into a fixed
// sparky-mode invocation; there is no path for arbitrary recipes, containers,
// or shell arguments.
export const VALIDATED_RECIPE_GROUPS = Object.freeze([
  Object.freeze({
    label: "Jabber1+Jabber2 - TP2",
    recipes: Object.freeze([
      "qwen38-flash-next-tp2",
      "minimax-m25-tp2",
      "gemma4-26b-tp2",
      "deepseek1214-tp2",
    ]),
  }),
  Object.freeze({
    label: "Jabber1 - TP1",
    recipes: Object.freeze(["h48-v54-shared-v1"]),
  }),
  Object.freeze({
    label: "Jabber2 - TP1",
    recipes: Object.freeze([
      "nemotron35-bolt-tp1",
      "qwen38-flash-next-h48-v54-jabber2-tp1",
    ]),
  }),
]);

export const ALLOWED_RECIPES = Object.freeze(
  VALIDATED_RECIPE_GROUPS.flatMap((group) => group.recipes),
);

/**
 * Control actions accepted by the admin endpoint.
 *
 * GXTD-1088 — reservation & run-mode ops (spec: docs/plans/sparkrun-ui-evaluation/
 * reservation-and-run-modes-spec.md §5A/§6.1/§7). The dispatch shape below is the
 * single place that defines how each action maps to a `sparky-mode` subcommand:
 *
 *   reserve <host> --reason "..." [--for <dur>] [--by <user>]
 *   unreserve [host]
 *   reconcile            (reconcile-all §5A — machine-executed under the endpoint's
 *                         delegated non-owner identity, no host scope)
 *   evict <host> <target> (Tier-2 forced eviction — owner-authorized; the API
 *                         requires an explicit confirm: true that the UI surfaces)
 *
 * Args are passed to spawn(1) as an argv array — no shell — so values can never
 * be injected; the regex/enum validation below is defense-in-depth for clean
 * errors, not a security boundary by itself. If the backend task (sparky-mode
 * subcommands) adjusts its surface, update ONLY the switch in planSparkyCommand
 * and the validation in normalizeRequest.
 */
export const ALLOWED_ACTIONS = Object.freeze([
  "start",
  "stop",
  "status",
  "reserve",
  "unreserve",
  "reconcile",
  "evict",
]);

export const SPARK_HOSTS = Object.freeze(["jabber1", "jabber2"]);

export const SPARKY_SSH_TARGET = process.env.SPARKY_MODE_SSH_TARGET || "chatter";
export const SPARKY_MODE_REMOTE =
  process.env.SPARKY_MODE_REMOTE || "/home/barry/.local/bin/sparky-mode";

export class ControlError extends Error {
  constructor(message, status = 400, code = "control_error") {
    super(message);
    this.name = "ControlError";
    this.status = status;
    this.code = code;
  }
}

export function isAdminGroups(value) {
  if (Array.isArray(value)) value = value.join(",");
  return String(value ?? "")
    .split(/[,;| ]+/)
    .filter(Boolean)
    .includes(ADMIN_GROUP);
}

export function evalRecipeAllowlist(options) {
  // Optional eval-collection allowlist. Return null when no option is given
  // (back-compatible default: only VALIDATED_RECIPE_GROUPS names are allowed).
  const names = options && options.evalRecipeNames;
  if (names === undefined || names === null) return null;
  const list = typeof names === "string" ? [names] : Array.isArray(names) ? names : [...names];
  return new Set(list.filter((name) => typeof name === "string" && name.length > 0));
}

/** Max length for a free-text reservation reason. */
const REASON_MAX = 512;
/** Duration token: 30m / 4h / 1d style (positive integer + s/m/h/d unit). */
const FOR_RE = /^[1-9][0-9]*[smhd]$/;
/** `--by` identity: username-ish, no whitespace or flags. */
const BY_RE = /^[A-Za-z0-9._-]{1,32}$/;
/** Evict target: workload/recipe identifier — no leading flag, no whitespace. */
const EVICT_TARGET_RE = /^[A-Za-z0-9._:][A-Za-z0-9._:/-]{0,127}$/;

function requireHost(action, value) {
  const host = typeof value === "string" ? value.trim() : "";
  if (!SPARK_HOSTS.includes(host)) {
    throw new ControlError(
      `invalid or missing host for ${action} (expected one of: ${SPARK_HOSTS.join(", ")})`,
      400,
      "invalid_request",
    );
  }
  return host;
}

/** Per-action wall clock for spawning sparky-mode (ms). */
export function actionTimeoutMs(action) {
  // start spawns a workload; evict may have to drain GPU memory from a
  // displaced job. Everything else (status/reserve/unreserve/reconcile) is a
  // bounded control-plane operation.
  if (action === "start" || action === "evict") return 1_800_000;
  return 660_000;
}

export function normalizeRequest(input, options = {}) {
  const evalNames = evalRecipeAllowlist(options);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ControlError("request body must be an object", 400, "invalid_request");
  }
  const action = typeof input.action === "string" ? input.action.trim() : "";
  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new ControlError(
      `action not allowed: ${action || "(missing)"}`,
      400,
      "action_not_allowed",
    );
  }

  const fields = (() => {
    switch (action) {
      case "start":
      case "stop":
        return ["action", "recipe"];
      case "status":
        return ["action"];
      case "reserve":
        return ["action", "host", "reason", "for", "by"];
      case "unreserve":
        return ["action", "host"];
      case "reconcile":
        return ["action"];
      case "evict":
        return ["action", "host", "target", "confirm"];
    }
  })();
  for (const key of Object.keys(input)) {
    if (!fields.includes(key)) {
      throw new ControlError(`request field not allowed: ${key}`, 400, "invalid_request");
    }
  }

  if (action === "status") {
    if (input.recipe !== undefined && input.recipe !== null && String(input.recipe).trim() !== "") {
      throw new ControlError("status does not accept a recipe", 400, "invalid_request");
    }
    return { action, recipe: null, host: null, target: null };
  }

  if (action === "start" || action === "stop") {
    const recipe = typeof input.recipe === "string" ? input.recipe.trim() : "";
    if (!ALLOWED_RECIPES.includes(recipe) && !(evalNames !== null && evalNames.has(recipe))) {
      throw new ControlError(
        `recipe is not in the validated sparky-mode allowlist: ${recipe || "(missing)"}`,
        403,
        "recipe_not_allowed",
      );
    }
    return { action, recipe, host: null, target: null };
  }

  if (action === "reconcile") {
    // reconcile-all is global (§5A): no host scope, one idempotent machine op.
    return { action, recipe: null, host: null, target: null };
  }

  if (action === "reserve") {
    const host = requireHost("reserve", input.host);
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!reason || reason.length > REASON_MAX) {
      throw new ControlError(
        `reservation reason is required (1-${REASON_MAX} characters)`,
        400,
        "invalid_request",
      );
    }
    if (/[\u0000-\u001f]/.test(reason)) {
      throw new ControlError("reservation reason contains control characters", 400, "invalid_request");
    }
    let forDur = null;
    if (input.for !== undefined && input.for !== null && String(input.for).trim() !== "") {
      forDur = String(input.for).trim();
      if (!FOR_RE.test(forDur)) {
        throw new ControlError(
          `invalid duration: ${forDur} (expected e.g. 30m, 4h, 1d)`,
          400,
          "invalid_request",
        );
      }
    }
    let by = null;
    if (input.by !== undefined && input.by !== null && String(input.by).trim() !== "") {
      by = String(input.by).trim();
      if (!BY_RE.test(by)) {
        throw new ControlError(`invalid by value: ${by}`, 400, "invalid_request");
      }
    }
    return { action, recipe: null, host, target: null, reason, for: forDur, by };
  }

  if (action === "unreserve") {
    // Escape hatch: optional host; omitting it releases every host's holds.
    let host = null;
    if (input.host !== undefined && input.host !== null && String(input.host).trim() !== "") {
      host = requireHost("unreserve", input.host);
    }
    return { action, recipe: null, host, target: null };
  }

  // action === "evict"
  const host = requireHost("evict", input.host);
  const target = typeof input.target === "string" ? input.target.trim() : "";
  if (!EVICT_TARGET_RE.test(target)) {
    throw new ControlError(
      `invalid evict target: ${target || "(missing)"} (workload identifier expected)`,
      400,
      "invalid_request",
    );
  }
  // Tier-2 forced eviction is owner-authorized only; the UI must surface an
  // explicit confirmation step, and the API refuses the dispatch without it.
  if (input.confirm !== true) {
    throw new ControlError(
      "evict requires explicit owner confirmation (send confirm: true)",
      400,
      "confirm_required",
    );
  }
  return { action, recipe: null, host, target };
}

export function planSparkyCommand(input, options = {}) {
  const plan = normalizeRequest(input, options);
  const hostTarget = options.sshTarget || SPARKY_SSH_TARGET;
  const remote = options.sparkyModePath || SPARKY_MODE_REMOTE;
  const args = [
    "ssh",
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "UserKnownHostsFile=/home/app/.ssh/known_hosts",
    "-o",
    "StrictHostKeyChecking=yes",
    hostTarget,
    remote,
    plan.action,
  ];
  switch (plan.action) {
    case "start":
    case "stop":
      if (plan.recipe) args.push(plan.recipe);
      break;
    case "reserve":
      args.push(plan.host, "--reason", plan.reason);
      if (plan.for) args.push("--for", plan.for);
      if (plan.by) args.push("--by", plan.by);
      break;
    case "unreserve":
      if (plan.host) args.push(plan.host);
      break;
    case "evict":
      args.push(plan.host, plan.target);
      break;
    case "status":
    case "reconcile":
      break;
  }
  return {
    action: plan.action,
    recipe: plan.recipe,
    host: plan.host ?? null,
    target: plan.target ?? null,
    args,
  };
}
