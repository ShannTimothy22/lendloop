import { ConvexError } from "convex/values";

/**
 * Text that is safe to show a user for a failed Convex call.
 *
 * Only messages from our own ConvexErrors are shown: those are written in
 * convex/functions.ts for end users ("Name must be between 1 and 80
 * characters."). Anything else (a bug, a validator rejection, a network
 * failure) gets the generic fallback, so raw error text, which in development
 * includes function names and stack details, never ends up in the UI.
 */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ConvexError) {
    const data: unknown = error.data;
    if (
      typeof data === "object" &&
      data !== null &&
      "message" in data &&
      typeof data.message === "string"
    ) {
      return data.message;
    }
  }
  return fallback;
}
