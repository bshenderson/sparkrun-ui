/**
 * Map an eval entry's surface + preferred host to its display group label,
 * mirroring the control page's validated recipe groups (lib/sparky-control.mjs
 * VALIDATED_RECIPE_GROUPS) so promoted recipes land in the matching sub-panel.
 *
 * TP1 entries pin to the jabber2 default; a `preferred_host` of "jabber1"
 * routes them to the dedicated "Jabber1 - TP1" group instead (GXTD-1091).
 */
export function evalGroupLabel(input: {
  surface?: string | null;
  preferred_host?: string | null;
}): string {
  if (input.surface === "tp2") return "Jabber1+Jabber2 - TP2";
  if (input.preferred_host === "jabber1") return "Jabber1 - TP1";
  return "Jabber2 - TP1";
}
