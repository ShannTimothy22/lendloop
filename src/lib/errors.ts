import { ConvexError } from "convex/values";
// Type-only import: it keeps this list in sync with the server (a new code is
// a compile error here until it has a message) without bundling server code.
import type { ErrorCode } from "../../convex/functions";

const GENERIC = "Something went wrong. Please try again.";

function convexErrorData(
  error: unknown,
): { code?: string; message?: string } | null {
  if (!(error instanceof ConvexError)) {
    return null;
  }
  const data: unknown = error.data;
  if (typeof data !== "object" || data === null) {
    return null;
  }
  const { code, message } = data as { code?: unknown; message?: unknown };
  return {
    code: typeof code === "string" ? code : undefined,
    message: typeof message === "string" ? message : undefined,
  };
}

/**
 * Turns a failed Convex call into text that is safe and useful to show.
 *
 * Only our own ConvexErrors are interpreted. Anything else (a bug, a rejected
 * argument, a dropped connection) gets the generic message, so raw error
 * text, which in development includes function names and stack details, never
 * reaches the screen.
 *
 * For INVALID_INPUT and CONFLICT the server's message is shown as written,
 * because it is the specific reason ("This tool has pending requests. Decline
 * them before removing it."). The other codes get one fixed sentence each.
 */
export function friendlyError(error: unknown): string {
  const data = convexErrorData(error);
  if (data === null) {
    return GENERIC;
  }
  const byCode: Record<ErrorCode, string> = {
    UNAUTHENTICATED: "Your session has ended. Sign in again to continue.",
    NOT_REGISTERED:
      "Your account is still being set up. Try again in a moment.",
    FORBIDDEN: "You don't have permission to do that.",
    NOT_FOUND: "That no longer exists. It may have just been removed.",
    INVALID_STATE:
      "This request was already updated, so that action no longer applies. The list shows its current status.",
    INVALID_INPUT: data.message ?? GENERIC,
    CONFLICT: data.message ?? GENERIC,
  };
  return data.code !== undefined && data.code in byCode
    ? byCode[data.code as ErrorCode]
    : GENERIC;
}
