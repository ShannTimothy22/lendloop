// The single entry point for defining client-callable Convex functions.
//
// This is the ONLY file allowed to import `query` / `mutation` / `action` /
// `httpAction` from
// `_generated/server` (enforced by ESLint, see eslint.config.mjs). Every other
// file must pick one of the wrappers below, which forces whoever writes a new
// function to state its access level by the name they import:
//
//   publicQuery                    no auth            (public tool list only)
//   identityMutation               Clerk identity     (users.store only)
//   userQuery / userMutation       signed-in user     -> ctx.user
//   adminQuery / adminMutation     signed-in admin    -> ctx.user
//   signedHttpAction               HMAC-signed HTTP   (n8n calling us)
//
// Rule: no function ever takes the caller's userId as an argument. The caller
// is always derived from ctx.auth, which Convex fills in from the verified JWT.

import {
  customCtx,
  customMutation,
  customQuery,
} from "convex-helpers/server/customFunctions";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  httpAction,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { verifyRequest } from "./hmac";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ErrorCode =
  | "UNAUTHENTICATED" // no valid Clerk session: the client must sign in
  | "NOT_REGISTERED" // valid session, but users.store has not created the row yet
  | "FORBIDDEN" // signed in, but not allowed to do this
  | "NOT_FOUND" // the referenced document does not exist
  | "INVALID_INPUT" // arguments passed validators but break a business rule
  | "INVALID_STATE" // the loan is not in a status that allows this change
  | "CONFLICT"; // valid on its own, but clashes with existing data (e.g. dates)

// ConvexError (unlike a plain Error) reaches the client with its `data` intact
// in production, so the UI can branch on a stable `code`. A plain Error is
// redacted to "Server Error" in production, which is what we want for bugs but
// not for expected, user-facing failures.
export function fail(code: ErrorCode, message: string): never {
  throw new ConvexError({ code, message });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type AnyCtx = QueryCtx | MutationCtx;

/** The verified Clerk identity of the caller, or UNAUTHENTICATED. */
export async function requireIdentity(ctx: AnyCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (identity === null) {
    fail("UNAUTHENTICATED", "You must be signed in.");
  }
  return identity;
}

/** The caller's row in `users`, looked up by the JWT's tokenIdentifier. */
export async function requireUser(ctx: AnyCtx): Promise<Doc<"users">> {
  const identity = await requireIdentity(ctx);
  const user = await ctx.db
    .query("users")
    .withIndex("by_token", (q) =>
      q.eq("tokenIdentifier", identity.tokenIdentifier),
    )
    .unique();
  if (user === null) {
    // Signed in with Clerk, but users.store has not run yet. This gets its own
    // code because the fix is different: the client should call users.store
    // and retry, not send the person back to the sign-in page.
    fail("NOT_REGISTERED", "No user record for this session yet.");
  }
  return user;
}

/** Like requireUser, and the caller's role (read from the DB) must be admin. */
export async function requireAdmin(ctx: AnyCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (user.role !== "admin") {
    fail("FORBIDDEN", "Admin access required.");
  }
  return user;
}

/**
 * Loads a tool and checks the caller OWNS it. Admins get no exception here;
 * use requireToolOwnerOrAdmin for the one action where they do. Having two
 * explicitly named helpers means the stricter rule is the default and the
 * admin override has to be asked for by name.
 *
 * Takes the ctx produced by userQuery/userMutation, so `ctx.user` is always
 * the authenticated caller and never a value supplied by the client.
 *
 * NOT_FOUND vs FORBIDDEN does reveal whether a tool id exists, which is fine
 * here because every signed-in user can already list all tools.
 */
export async function requireToolOwner(
  ctx: AnyCtx & { user: Doc<"users"> },
  toolId: Id<"tools">,
): Promise<Doc<"tools">> {
  const tool = await ctx.db.get("tools", toolId);
  if (tool === null) {
    fail("NOT_FOUND", "Tool not found.");
  }
  if (tool.ownerId !== ctx.user._id) {
    fail("FORBIDDEN", "You can only modify your own listings.");
  }
  return tool;
}

/**
 * Loads a tool and checks the caller is its owner or an admin. Only removing a
 * listing uses this: taking a listing down is a moderation power, editing
 * someone else's listing is not.
 */
export async function requireToolOwnerOrAdmin(
  ctx: AnyCtx & { user: Doc<"users"> },
  toolId: Id<"tools">,
): Promise<Doc<"tools">> {
  const tool = await ctx.db.get("tools", toolId);
  if (tool === null) {
    fail("NOT_FOUND", "Tool not found.");
  }
  if (tool.ownerId !== ctx.user._id && ctx.user.role !== "admin") {
    fail("FORBIDDEN", "You can only modify your own listings.");
  }
  return tool;
}

/**
 * Loads a loan, but only for someone who is allowed to know it exists: its
 * borrower, the owner of the tool, or an admin (who can list every loan).
 *
 * For anyone else a real loan gets exactly the same answer as an id that
 * points at nothing. Loans are private to the people in them, so "FORBIDDEN"
 * here would confirm to a stranger that the id is a real loan. (Tools are
 * different: requireToolOwner may say FORBIDDEN, because every signed-in user
 * can list every tool anyway.)
 *
 * Being let through here grants nothing by itself. Each caller below still
 * checks that this person may do the action, and admins never may.
 */
async function loadVisibleLoan(
  ctx: AnyCtx & { user: Doc<"users"> },
  loanId: Id<"loans">,
): Promise<Doc<"loans">> {
  const loan = await ctx.db.get("loans", loanId);
  if (
    loan === null ||
    (loan.borrowerId !== ctx.user._id &&
      loan.ownerId !== ctx.user._id &&
      ctx.user.role !== "admin")
  ) {
    fail("NOT_FOUND", "Loan not found.");
  }
  return loan;
}

/**
 * Loads a loan and checks the caller is the OWNER of the lent tool. Used for
 * approve, decline and markReturned.
 *
 * The check compares against loan.ownerId, which was copied from the tool by
 * the server when the request was created; nothing the client sends is used
 * to decide who the owner is. Admins are deliberately not let through here:
 * the admin role can view loans and remove listings, not make lending
 * decisions on someone else's behalf.
 */
export async function requireLoanOwner(
  ctx: AnyCtx & { user: Doc<"users"> },
  loanId: Id<"loans">,
): Promise<Doc<"loans">> {
  const loan = await loadVisibleLoan(ctx, loanId);
  if (loan.ownerId !== ctx.user._id) {
    fail("FORBIDDEN", "Only the tool's owner can do this.");
  }
  return loan;
}

/**
 * Loads a loan and checks the caller is one of its two PARTIES: the borrower
 * or the owner of the lent tool. Returns which one, because the two do not
 * always have the same rights (see loans.cancel). Used for cancel.
 *
 * Both ids on the loan were written by the server when the request was
 * created, and the caller is ctx.user, so nothing the client sends decides
 * who counts as a party. Admins are not let through, for the same reason as
 * in requireLoanOwner: overseeing loans is not the same as deciding them.
 * (An admin is the only caller who reaches the FORBIDDEN at the end: anyone
 * else who is not a party was already answered NOT_FOUND.)
 */
export async function requireLoanParty(
  ctx: AnyCtx & { user: Doc<"users"> },
  loanId: Id<"loans">,
): Promise<{ loan: Doc<"loans">; party: "borrower" | "owner" }> {
  const loan = await loadVisibleLoan(ctx, loanId);
  if (loan.borrowerId === ctx.user._id) {
    return { loan, party: "borrower" };
  }
  if (loan.ownerId === ctx.user._id) {
    return { loan, party: "owner" };
  }
  fail("FORBIDDEN", "Only the borrower or the tool's owner can do this.");
}

// ---------------------------------------------------------------------------
// Function builders
// ---------------------------------------------------------------------------

/** No authentication. Only for data that is safe to show to anyone. */
export const publicQuery = customQuery(
  query,
  customCtx(async () => ({})),
);

/**
 * Requires a verified Clerk identity but not a users row. Only users.store
 * uses this, because it is the function that creates the row.
 */
export const identityMutation = customMutation(
  mutation,
  customCtx(async (ctx: MutationCtx) => ({
    identity: await requireIdentity(ctx),
  })),
);

/** Signed-in user. Adds `ctx.user`. */
export const userQuery = customQuery(
  query,
  customCtx(async (ctx: QueryCtx) => ({ user: await requireUser(ctx) })),
);

/** Signed-in user. Adds `ctx.user`. */
export const userMutation = customMutation(
  mutation,
  customCtx(async (ctx: MutationCtx) => ({ user: await requireUser(ctx) })),
);

/** Signed-in admin. Adds `ctx.user`. */
export const adminQuery = customQuery(
  query,
  customCtx(async (ctx: QueryCtx) => ({ user: await requireAdmin(ctx) })),
);

/** Signed-in admin. Adds `ctx.user`. */
export const adminMutation = customMutation(
  mutation,
  customCtx(async (ctx: MutationCtx) => ({ user: await requireAdmin(ctx) })),
);

// ---------------------------------------------------------------------------
// HTTP endpoints (n8n -> Convex)
// ---------------------------------------------------------------------------

/** Far more than any body these endpoints expect; larger ones are refused. */
const MAX_HTTP_BODY_CHARS = 64 * 1024;

// Handlers that went through signedHttpAction. http.test.ts checks every
// registered route against this, so a route cannot be added with a raw,
// unauthenticated handler without a test failing.
const signedHandlers = new WeakSet<object>();

export function isSignedHttpAction(handler: unknown): boolean {
  return typeof handler === "function" && signedHandlers.has(handler);
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * The only way to define an HTTP endpoint. An HTTP action is reachable by
 * anyone on the internet with no session at all, so this is the endpoint's
 * entire authentication: the request must carry a valid HMAC signature made
 * with CONVEX_HTTP_SECRET (see convex/hmac.ts), and the handler does not run
 * until that has been checked.
 *
 *   - The body is read once, as raw text, and that exact text is what is
 *     verified and then handed to the handler. Nothing is parsed before the
 *     signature is known to be good.
 *   - Every refusal is the same 401. The reason goes to our log only;
 *     telling a forger which check failed would help them.
 *   - The secret is this direction's own. A signature made with
 *     N8N_WEBHOOK_SECRET (Convex -> n8n) does not open these endpoints, so a
 *     leak of one secret does not compromise the other direction.
 *   - If the secret is not configured, verifyRequest refuses everything.
 *
 *   - The signature covers the method and the path as well as the body, and
 *     they are taken here from the request itself (request.method and the
 *     path of request.url, as Convex received it). A request captured on its
 *     way to one endpoint is therefore refused at every other one.
 *   - A query string is refused. It is not part of the signed path, no
 *     endpoint takes one, and the handler is only ever given the body, so
 *     nothing unsigned can reach it.
 *
 * What remains possible is replaying a captured request to the SAME endpoint
 * within five minutes. That is why every endpoint is idempotent, and why each
 * still validates its body strictly.
 */
export function signedHttpAction(
  handler: (ctx: ActionCtx, request: { rawBody: string }) => Promise<Response>,
) {
  const wrapped = httpAction(async (ctx, request) => {
    const rawBody = await request.text();
    if (rawBody.length > MAX_HTTP_BODY_CHARS) {
      return jsonResponse(413, { error: "payload too large" });
    }
    const url = new URL(request.url);
    const verdict =
      // Any "?" at all, even with nothing after it.
      request.url.includes("?")
        ? ({ ok: false, reason: "UNSIGNED_QUERY" } as const)
        : await verifyRequest({
            secret: process.env.CONVEX_HTTP_SECRET ?? "",
            method: request.method,
            path: url.pathname,
            rawBody,
            headers: request.headers,
            nowMs: Date.now(),
          });
    if (!verdict.ok) {
      console.warn(`Refused an HTTP request: ${verdict.reason}`);
      return jsonResponse(401, { error: "unauthorized" });
    }
    return await handler(ctx, { rawBody });
  });
  signedHandlers.add(wrapped);
  return wrapped;
}
