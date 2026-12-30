import { ORPCError } from "@orpc/server";

export const READ_ONLY_MESSAGE = "sparkrun-ui is deployed read-only";

export function readOnlyForbidden(): never {
  throw new ORPCError("FORBIDDEN", { message: READ_ONLY_MESSAGE });
}
