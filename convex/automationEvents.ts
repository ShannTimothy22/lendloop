import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
// Internal functions are not client-callable, so they are not among the
// restricted builders (see convex/functions.ts).
import { internalMutation, type MutationCtx } from "./_generated/server";
import { fail } from "./functions";
import {
  automationEventTypeValidator,
  automationStatusValidator,
} from "./schema";

export type AutomationEventInput = {
  loanId?: Id<"loans">;
  detail?: string;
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
      detail: event.detail,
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

/** An n8n workflow or execution id: no separators, so keys cannot collide. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** A workflow or node name: letters, digits and a little punctuation. */
const LABEL_PATTERN = /^[\p{L}\p{N} .:()_-]{1,100}$/u;

/**
 * Records that a run of an n8n workflow failed, as reported by the error
 * workflow. This is what keeps a failure from staying inside n8n, where
 * nobody using the app would see it.
 *
 * Idempotent on workflow + execution: the error workflow retrying its report
 * is the same record.
 *
 * The request was signed, but what it says is still checked. Every field
 * must match a narrow pattern, and there is deliberately no field for the
 * error message: a mail server's or an HTTP error can quote an email address
 * or other data from the run. The log keeps where it failed; the details stay
 * in n8n's own execution list, found by the execution id.
 *
 * The type, the status and the "error:" key prefix are fixed here, so this
 * can only ever create workflow-error records.
 */
export const recordWorkflowError = internalMutation({
  args: {
    workflowId: v.string(),
    workflowName: v.string(),
    executionId: v.string(),
    node: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (
      !ID_PATTERN.test(args.workflowId) ||
      !ID_PATTERN.test(args.executionId) ||
      !LABEL_PATTERN.test(args.workflowName) ||
      !LABEL_PATTERN.test(args.node)
    ) {
      fail("INVALID_INPUT", "Malformed workflow error report.");
    }
    await recordAutomationEvent(ctx, {
      type: "workflow_error",
      idempotencyKey: `error:${args.workflowId}:${args.executionId}`,
      status: "failed",
      reason: "WORKFLOW_ERROR",
      detail: `${args.workflowName} · ${args.node} · execution ${args.executionId}`,
      attempt: 1,
    });
    return null;
  },
});
