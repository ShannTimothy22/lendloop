import { v } from "convex/values";
// Internal functions are not client-callable, so they are not among the
// restricted builders (see convex/functions.ts).
import { internalMutation } from "./_generated/server";
import {
  automationEventTypeValidator,
  automationStatusValidator,
} from "./schema";

/**
 * The only writer of automationEvents. Internal: it is called by the
 * notification action, never by a browser.
 *
 * Writing is idempotent on idempotencyKey: the first call for a key inserts
 * the row, every later call updates that same row. A retry, or the same
 * result reported twice, therefore never produces a second record. The
 * lookup and the write happen in one mutation, which Convex runs as a
 * serializable transaction, so two concurrent calls for a new key cannot both
 * insert.
 *
 * One rule on updates: a row that says "sent" stays "sent". The message went
 * out; a stray late report of an earlier failed attempt must not make the
 * log claim otherwise.
 */
export const record = internalMutation({
  args: {
    loanId: v.id("loans"),
    type: automationEventTypeValidator,
    idempotencyKey: v.string(),
    status: automationStatusValidator,
    reason: v.optional(v.string()),
    attempt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();

    if (existing === null) {
      await ctx.db.insert("automationEvents", {
        loanId: args.loanId,
        type: args.type,
        idempotencyKey: args.idempotencyKey,
        status: args.status,
        reason: args.reason,
        attempts: args.attempt,
        createdAt: now,
        updatedAt: now,
      });
      return null;
    }
    if (existing.status === "sent") {
      return null;
    }
    await ctx.db.patch("automationEvents", existing._id, {
      status: args.status,
      // Passing undefined removes the field, so a row that becomes "sent"
      // does not keep the reason of an earlier failure.
      reason: args.reason,
      attempts: Math.max(existing.attempts, args.attempt),
      updatedAt: now,
    });
    return null;
  },
});
