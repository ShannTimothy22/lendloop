import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { dayNumber, earliestToday, rangesOverlap } from "./dates";
import {
  fail,
  requireLoanBorrower,
  requireLoanOwner,
  userMutation,
} from "./functions";
import { MAX_LOAN_DAYS } from "./limits";
import { canTransition, transitionLoan } from "./loanStatus";

type DayRange = { startDate: string; endDate: string };

/**
 * Business rules for a requested date range. The argument validator only says
 * "two strings", so everything else is checked here, on the server.
 */
function validateLoanDates(range: DayRange, nowMs: number): void {
  const start = dayNumber(range.startDate);
  const end = dayNumber(range.endDate);
  if (start === null || end === null) {
    fail("INVALID_INPUT", "Dates must be real calendar days (YYYY-MM-DD).");
  }
  if (start > end) {
    fail("INVALID_INPUT", "The end date cannot be before the start date.");
  }
  if (range.startDate < earliestToday(nowMs)) {
    fail("INVALID_INPUT", "The start date cannot be in the past.");
  }
  if (end - start + 1 > MAX_LOAN_DAYS) {
    fail("INVALID_INPUT", `A loan can be at most ${MAX_LOAN_DAYS} days.`);
  }
}

/**
 * Throws CONFLICT if the tool already has an APPROVED loan on any of these
 * days. Pending requests do not block each other: several neighbors may ask
 * for the same days and the owner picks one.
 *
 * Reading "approved loans of this tool" through the index is what makes this
 * safe under concurrency. Convex mutations are serializable transactions: if
 * two mutations both pass this check and then both try to create an approved
 * loan for the tool, the second one to commit is re-run because the rows it
 * read have changed, sees the first one's loan, and fails here.
 */
async function assertNoApprovedOverlap(
  ctx: MutationCtx,
  toolId: Id<"tools">,
  range: DayRange,
): Promise<void> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  if (approved.some((loan) => rangesOverlap(loan, range))) {
    fail("CONFLICT", "This tool is already booked for some of those days.");
  }
}

/**
 * Ask to borrow a tool. The borrower is the authenticated caller and the
 * owner is read from the tool: neither can be supplied by the client, and the
 * status always starts as "requested".
 */
export const request = userMutation({
  args: {
    toolId: v.id("tools"),
    startDate: v.string(),
    endDate: v.string(),
  },
  returns: v.id("loans"),
  handler: async (ctx, args) => {
    const tool = await ctx.db.get("tools", args.toolId);
    if (tool === null) {
      fail("NOT_FOUND", "Tool not found.");
    }
    if (tool.ownerId === ctx.user._id) {
      fail("FORBIDDEN", "You cannot borrow your own tool.");
    }
    const range = { startDate: args.startDate, endDate: args.endDate };
    validateLoanDates(range, Date.now());
    await assertNoApprovedOverlap(ctx, tool._id, range);

    const loanId = await ctx.db.insert("loans", {
      toolId: tool._id,
      borrowerId: ctx.user._id,
      ownerId: tool.ownerId,
      ...range,
      status: "requested",
    });

    // TODO(n8n-step): notify the owner that a request was created. This is the
    // one notification that does not come from a status change, so it is
    // scheduled here rather than in transitionLoan (same webhook, same
    // "skipped / NO_VERIFIED_EMAIL" rule).
    return loanId;
  },
});

/**
 * Owner accepts a request.
 *
 * The overlap rule is checked again here, not only in `request`: two
 * neighbors can both ask for the same days while nothing is approved yet, and
 * both requests are valid at that point. Only the first approval may win.
 */
export const approve = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loan = await requireLoanOwner(ctx, args.loanId);
    // Only a loan that can still be approved is checked for date clashes, so
    // approving e.g. a declined loan reports INVALID_STATE, not CONFLICT.
    if (canTransition(loan.status, "approved")) {
      await assertNoApprovedOverlap(ctx, loan.toolId, loan);
    }
    await transitionLoan(ctx, loan, "approved");
    return null;
  },
});

/** Owner turns a request down. */
export const decline = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loan = await requireLoanOwner(ctx, args.loanId);
    await transitionLoan(ctx, loan, "declined");
    return null;
  },
});

/**
 * Borrower withdraws their own request. "Only while requested" is not
 * re-implemented here: the transition table has no approved -> cancelled, so
 * transitionLoan rejects it.
 */
export const cancel = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loan = await requireLoanBorrower(ctx, args.loanId);
    await transitionLoan(ctx, loan, "cancelled");
    return null;
  },
});

/**
 * Owner confirms the tool came back. Owner only, by decision: the owner is
 * the one who physically receives the tool, so only they can attest to it. If
 * the borrower could do this, the person with a reason to end the obligation
 * (and the overdue reminders) could do so without returning anything.
 */
export const markReturned = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loan = await requireLoanOwner(ctx, args.loanId);
    await transitionLoan(ctx, loan, "returned");
    return null;
  },
});
