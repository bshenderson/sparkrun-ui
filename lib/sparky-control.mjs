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

export const ALLOWED_ACTIONS = Object.freeze(["start", "stop", "status"]);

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
  for (const key of Object.keys(input)) {
    if (key !== "action" && key !== "recipe") {
      throw new ControlError(`request field not allowed: ${key}`, 400, "invalid_request");
    }
  }

  if (action === "status") {
    if (input.recipe !== undefined && input.recipe !== null && String(input.recipe).trim() !== "") {
      throw new ControlError("status does not accept a recipe", 400, "invalid_request");
    }
    return { action, recipe: null };
  }

  const recipe = typeof input.recipe === "string" ? input.recipe.trim() : "";
  if (!ALLOWED_RECIPES.includes(recipe) && !(evalNames !== null && evalNames.has(recipe))) {
    throw new ControlError(
      `recipe is not in the validated sparky-mode allowlist: ${recipe || "(missing)"}`,
      403,
      "recipe_not_allowed",
    );
  }
  return { action, recipe };
}

export function planSparkyCommand(input, options = {}) {
  const { action, recipe } = normalizeRequest(input, options);
  const target = options.sshTarget || SPARKY_SSH_TARGET;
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
    target,
    remote,
    action,
  ];
  if (recipe) args.push(recipe);
  return { action, recipe, args };
}
