import { v } from "convex/values";
// internalMutation is not client-callable, so it is not one of the restricted
// builders and can be imported directly.
import { internalMutation } from "./_generated/server";
import {
  adminMutation,
  adminQuery,
  fail,
  identityMutation,
  userQuery,
} from "./functions";
import { roleValidator } from "./schema";

const USER_NAME_MAX = 100;

/**
 * A JWT claim as a clean string, or undefined when it is missing, null, not a
 * string, or blank. Clerk renders a claim such as "{{user.full_name}}" as JSON
 * null when the user has no name, so claims are normalized before they are
 * stored instead of being trusted to have the documented type.
 */
function claimString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Shortens text to at most `max` UTF-16 units without cutting a character in
 * half. Characters outside the basic plane (most emoji) take two units, a
 * "surrogate pair"; a plain slice() between the two leaves a lone half, which
 * is not valid Unicode. If the cut lands there, the whole character is
 * dropped. The result is trimmed again so a cut cannot end in a space.
 */
function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const lastKept = text.charCodeAt(max - 1);
  const splitsPair = lastKept >= 0xd800 && lastKept <= 0xdbff;
  return text.slice(0, splitsPair ? max - 1 : max).trimEnd();
}

/**
 * Called by the client right after sign-in. Creates the caller's users row,
 * or refreshes name/email on an existing one.
 *
 * It takes NO arguments: everything is read from the verified JWT. `role` is
 * hard-coded to "user" on create and never touched on update, so there is no
 * input a client could send to make themselves an admin. Because `args` is an
 * empty object validator, Convex rejects a call like store({ role: "admin" })
 * before this handler even runs.
 */
export const store = identityMutation({
  args: {},
  returns: v.id("users"),
  handler: async (ctx) => {
    const { identity } = ctx;
    // name and email are claims of the verified Clerk session token (added in
    // the Clerk dashboard under Sessions > Customize session token). They are
    // never taken from arguments: a client could send any name or, worse, any
    // email, and notifications would then go to an address the user does not
    // own.
    // A long name is shortened rather than rejected: refusing it would lock
    // the person out of the app over something they cannot fix here.
    const name = truncate(
      claimString(identity.name) ??
        claimString(identity.nickname) ??
        "Neighbor",
      USER_NAME_MAX,
    );
    // The email is where notifications will be sent, so it is kept only when
    // Clerk asserts it is verified. The check is strictly `=== true`: a missing
    // claim, false, or a stringly "true" all count as unverified. Failing
    // closed means a misconfigured token leaves the user without an email
    // rather than with one we cannot vouch for. If a stored email later stops
    // being verified, the patch below removes it.
    //
    // TODO(n8n-step): "no email on file" must never fail silently. When a
    // notification or reminder has no verified email to send to, the dispatch
    // code must record an automationEvents row with status "skipped" and
    // reason "NO_VERIFIED_EMAIL" instead of dropping it (see the note in
    // convex/schema.ts). Until then the only signal is the header warning in
    // src/components/AuthControls.tsx.
    const email =
      identity.emailVerified === true
        ? claimString(identity.email)
        : undefined;

    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) =>
        q.eq("tokenIdentifier", identity.tokenIdentifier),
      )
      .unique();

    if (existing !== null) {
      if (existing.name !== name || existing.email !== email) {
        await ctx.db.patch("users", existing._id, { name, email });
      }
      return existing._id;
    }

    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      email,
      role: "user",
      trustedLender: false,
    });
  },
});

/**
 * The caller's own profile. Returns an explicit projection: tokenIdentifier
 * stays on the server because the client has no use for it.
 */
export const me = userQuery({
  args: {},
  returns: v.object({
    _id: v.id("users"),
    name: v.string(),
    email: v.optional(v.string()),
    role: roleValidator,
    trustedLender: v.boolean(),
  }),
  handler: async (ctx) => {
    const { _id, name, email, role, trustedLender } = ctx.user;
    return { _id, name, email, role, trustedLender };
  },
});

/**
 * Admin only: the people list behind "mark as Trusted Lender". This is the
 * one query that returns other users' ids, because the admin needs them to
 * call setTrustedLender. It still returns no email and no tokenIdentifier:
 * deciding who is a trusted lender takes a name and how many tools they list.
 */
export const listForAdmin = adminQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("users"),
      name: v.string(),
      role: roleValidator,
      trustedLender: v.boolean(),
      toolCount: v.number(),
    }),
  ),
  handler: async (ctx) => {
    const users = await ctx.db.query("users").order("desc").take(200);
    return await Promise.all(
      users.map(async (user) => {
        const tools = await ctx.db
          .query("tools")
          .withIndex("by_owner", (q) => q.eq("ownerId", user._id))
          .collect();
        return {
          _id: user._id,
          name: user.name,
          role: user.role,
          trustedLender: user.trustedLender,
          toolCount: tools.length,
        };
      }),
    );
  },
});

/**
 * Admin only. `targetUserId` is the lender being marked, not the caller: the
 * caller (and the proof that they are an admin) comes from ctx.auth via
 * adminMutation.
 */
export const setTrustedLender = adminMutation({
  args: { targetUserId: v.id("users"), trusted: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const target = await ctx.db.get("users", args.targetUserId);
    if (target === null) {
      fail("NOT_FOUND", "User not found.");
    }
    await ctx.db.patch("users", target._id, { trustedLender: args.trusted });
    return null;
  },
});

/**
 * Bootstrap / break-glass role change. This is an INTERNAL mutation: it is not
 * part of the public API, so no browser or HTTP client can call it. It can
 * only be run by someone with deploy access to the Convex project:
 *
 *   npx convex run users:setRole '{"userId":"<id from dashboard>","role":"admin"}'
 */
export const setRole = internalMutation({
  args: { userId: v.id("users"), role: roleValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const target = await ctx.db.get("users", args.userId);
    if (target === null) {
      fail("NOT_FOUND", "User not found.");
    }
    await ctx.db.patch("users", target._id, { role: args.role });
    return null;
  },
});
