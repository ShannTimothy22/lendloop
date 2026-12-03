// n8n -> Convex: overdue reminders.
//
// Once a day the n8n workflow asks which loans are overdue, emails each
// borrower, and reports back per loan whether that worked. These are the two
// internal functions behind the HTTP endpoints in convex/http.ts. They are
// internal, so the only way in is through a signed HTTP request.

import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { recordAutomationEvent } from "./automationEvents";
import { dayNumber, dayOfTimestamp, earliestToday } from "./dates";
import { fail } from "./functions";
import { REMOVED_TOOL_NAME } from "./notifications";
import { displayName } from "./views";

/** At most this many reminders per run; the rest wait for the next run. */
const MAX_REMINDERS_PER_RUN = 100;

/**
 * One reminder per loan per day. This key is what makes the write-back
 * idempotent: however often the result for a loan and day is reported, it is
 * the same record.
 */
export function reminderKey(loanId: string, reminderDate: string): string {
  return `reminder:${loanId}:${reminderDate}`;
}

/**
 * The loans to remind about right now, with exactly the fields the reminder
 * needs. The `returns` validator is strict, so nothing else can be added to
 * what leaves the database without editing it on purpose.
 *
 *   loanId, reminderDate   to report the result back (they form the key)
 *   toolName, endDate      "the drill was due back on the 17th"
 *   borrower name, email   who the reminder goes to
 *   ownerName              who to return it to (a name the borrower already
 *                          sees in the app)
 *
 * Deliberately absent: user ids, the owner's email, the start date, the
 * tool's description, anything about other loans.
 *
 * Overdue is the same rule as everywhere else (assertToolCanBeBooked): an
 * approved loan whose end date is over in every time zone.
 *
 * Two kinds of overdue loan are NOT returned:
 *   - one already reminded today (a "sent" record exists for today's key), so
 *     running the workflow twice in a day does not email anyone twice;
 *   - one whose borrower has no verified email. There is nothing n8n could do
 *     with it, so the address question never leaves Convex; it is recorded
 *     here as skipped / NO_VERIFIED_EMAIL instead of being silently dropped.
 *
 * That second point is why this is a mutation, and why the endpoint in
 * front of it is a POST and not a GET. Reading the list and recording the
 * skips happen in this one transaction on purpose: both come from the same
 * snapshot of the data, so what n8n is told and what the log says cannot
 * disagree (as they could if a borrower verified their address between a
 * separate read and a separate write). The write is idempotent (same key
 * every time that day), so n8n retrying the call is safe.
 */
export const collectOverdue = internalMutation({
  args: {},
  returns: v.object({
    reminderDate: v.string(),
    loans: v.array(
      v.object({
        loanId: v.id("loans"),
        toolName: v.string(),
        endDate: v.string(),
        borrower: v.object({ name: v.string(), email: v.string() }),
        ownerName: v.string(),
      }),
    ),
  }),
  handler: async (ctx) => {
    const now = Date.now();
    // The server names the day. n8n echoes it back with each result, so the
    // two sides cannot disagree about which day a reminder belongs to.
    const reminderDate = dayOfTimestamp(now);
    const overdueBefore = earliestToday(now);

    const approved = await ctx.db
      .query("loans")
      .withIndex("by_status", (q) => q.eq("status", "approved"))
      .collect();

    const loans = [];
    for (const loan of approved) {
      if (loan.endDate >= overdueBefore) {
        continue; // not overdue
      }
      if (loans.length >= MAX_REMINDERS_PER_RUN) {
        break;
      }
      const key = reminderKey(loan._id, reminderDate);
      const already = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("idempotencyKey", key))
        .unique();
      if (already?.status === "sent") {
        continue;
      }
      const borrower = await ctx.db.get("users", loan.borrowerId);
      if (borrower?.email === undefined) {
        await recordAutomationEvent(ctx, {
          loanId: loan._id,
          type: "overdue_reminder",
          idempotencyKey: key,
          recipient: "borrower",
          status: "skipped",
          reason: "NO_VERIFIED_EMAIL",
          attempt: 1,
        });
        continue;
      }
      const tool = await ctx.db.get("tools", loan.toolId);
      const owner = await ctx.db.get("users", loan.ownerId);
      loans.push({
        loanId: loan._id,
        toolName: tool?.name ?? REMOVED_TOOL_NAME,
        endDate: loan.endDate,
        borrower: { name: borrower.name, email: borrower.email },
        ownerName: displayName(owner ?? undefined),
      });
    }
    return { reminderDate, loans };
  },
});

/** A short machine-readable code, e.g. EMAIL_SEND_FAILED. Never free text. */
const REASON_PATTERN = /^[A-Z][A-Z0-9_]{0,39}$/;

/**
 * Records what happened to one reminder. Idempotent on loan + day.
 *
 * Everything is validated again here, although the request was signed: the
 * signature says who sent it, not that it makes sense.
 *   - loanId arrives as a string and is resolved with normalizeId, so an id
 *     from another table or a made-up one is NOT_FOUND, not a crash.
 *   - reminderDate must be a real day within one day of the server's own
 *     date. A result cannot be filed under an arbitrary day.
 *   - reason must be a short code. Free text is refused so that nothing
 *     personal (an address in an SMTP error, say) can end up in the log.
 *   - Only "sent" and "failed" can be reported. "skipped" is decided here.
 *
 * The event type and the key prefix are fixed in this function, so this
 * endpoint can only ever create or update overdue-reminder records.
 */
export const recordResult = internalMutation({
  args: {
    loanId: v.string(),
    reminderDate: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    reason: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loanId = ctx.db.normalizeId("loans", args.loanId);
    const loan = loanId === null ? null : await ctx.db.get("loans", loanId);
    if (loan === null) {
      fail("NOT_FOUND", "Loan not found.");
    }

    const reported = dayNumber(args.reminderDate);
    const today = dayNumber(dayOfTimestamp(Date.now()))!;
    if (reported === null || Math.abs(reported - today) > 1) {
      fail("INVALID_INPUT", "reminderDate must be today's date (YYYY-MM-DD).");
    }

    if (args.status === "failed") {
      if (args.reason === undefined || !REASON_PATTERN.test(args.reason)) {
        fail("INVALID_INPUT", "A failed reminder needs a reason code.");
      }
    } else if (args.reason !== undefined) {
      fail("INVALID_INPUT", "A sent reminder has no reason.");
    }

    await recordAutomationEvent(ctx, {
      loanId: loan._id,
      type: "overdue_reminder",
      idempotencyKey: reminderKey(loan._id, args.reminderDate),
      recipient: "borrower",
      status: args.status,
      reason: args.reason,
      attempt: 1,
    });
    return null;
  },
});
