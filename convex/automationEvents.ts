import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
// Internal functions are not client-callable, so they are not among the
// restricted builders (see convex/functions.ts).
import { internalMutation, type MutationCtx } from "./_generated/server";
import {
  automationEventTypeValidator,
  automationStatusValidator,
} from "./schema";

export type AutomationEventInput = {
  loanId: Id<"loans">;
  type: Doc<"automationEvents">["type"];
  idempotencyKey: string;
  status: Doc<"automationEvents">["status"];
  reason?: string;
  attempt: number;
};

/**
 * The only code that writes automationEvents.
 *
 * Writing is idempotent on idempotencyKey: the first call for a key inserts
 * the row, every later call updates that same row. A retry, or the same
 * result reported twice, therefore never produces a second record. The
 * lookup and the write happen inside one mutation, which Convex runs as a
 * serializable transaction, so two concurrent calls for a new key cannot both
 * insert.
 *
 * One rule on updates: a row that says "sent" stays "sent". The message went
 * out; a stray late report of an earlier failed attempt must not make the
 * log claim otherwise.
 */
export async function recordAutomationEvent(
  ctx: MutationCtx,
  event: AutomationEventInput,
): Promise<void> {
  const now = Date.now();
  const existing = await ctx.db
    .query("automationEvents")
    .withIndex("by_key", (q) => q.eq("idempotencyKey", event.idempotencyKey))
    .unique();

  if (existing === null) {
    await ctx.db.insert("automationEvents", {
      loanId: event.loanId,
      type: event.type,
      idempotencyKey: event.idempotencyKey,
      status: event.status,
      reason: event.reason,
      attempts: event.attempt,
      createdAt: now,
      updatedAt: now,
    });
    return;
  }
  if (existing.status === "sent") {
    return;
  }
  await ctx.db.patch("automationEvents", existing._id, {
    status: event.status,
    // Passing undefined removes the field, so a row that becomes "sent" does
    // not keep the reason of an earlier failure.
    reason: event.reason,
    attempts: Math.max(existing.attempts, event.attempt),
    updatedAt: now,
  });
}

/**
 * recordAutomationEvent as an internal mutation, for the notification action
 * (an action has no database access of its own). Internal: never callable by
 * a browser.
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
    await recordAutomationEvent(ctx, args);
    return null;
  },
});
