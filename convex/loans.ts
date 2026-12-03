import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  dayHasBegun,
  dayNumber,
  earliestToday,
  rangesOverlap,
} from "./dates";
import {
  adminQuery,
  fail,
  requireLoanOwner,
  requireLoanParty,
  userMutation,
  userQuery,
} from "./functions";
import { MAX_LOAN_DAYS } from "./limits";
import {
  OPEN_LOAN_STATUSES,
  canTransition,
  transitionLoan,
} from "./loanStatus";
import { scheduleLoanNotification } from "./notifications";
import { loanStatusValidator } from "./schema";
import {
  activityByLoan,
  cancelledByField,
  cancelledByOf,
  activityValidator,
  displayName,
  toolsById,
  usersById,
} from "./views";

const LIST_LIMIT = 200;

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
 * Throws CONFLICT if the tool cannot be booked for these days. Used by both
 * `request` and `approve`, so the two can never disagree. Two things block:
 *
 *   1. An OVERDUE loan: approved, its end date has passed, and it has not
 *      been marked returned. The calendar says the tool is free, but it is
 *      physically still with the borrower, so nothing new can be promised for
 *      ANY dates until the owner marks it returned. "Passed" uses the same
 *      rule as "not in the past" (earliestToday): the end date must be over
 *      in every time zone, so a loan is never treated as overdue while it is
 *      still its last day somewhere.
 *   2. An approved loan on any of the requested days.
 *
 * Pending requests do not block each other: several neighbors may ask for the
 * same days and the owner picks one.
 *
 * Reading "approved loans of this tool" through the index is what makes this
 * safe under concurrency. Convex mutations are serializable transactions: if
 * two mutations both pass this check and then both try to create an approved
 * loan for the tool, the second one to commit is re-run because the rows it
 * read have changed, sees the first one's loan, and fails here.
 */
async function assertToolCanBeBooked(
  ctx: MutationCtx,
  toolId: Id<"tools">,
  range: DayRange,
  nowMs: number,
): Promise<void> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  const today = earliestToday(nowMs);
  if (approved.some((loan) => loan.endDate < today)) {
    fail(
      "CONFLICT",
      "This tool has not been returned from an earlier loan yet.",
    );
  }
  if (approved.some((loan) => rangesOverlap(loan, range))) {
    fail("CONFLICT", "This tool is already booked for some of those days.");
  }
}

/**
 * Throws CONFLICT if this person already has an OPEN request (requested or
 * approved) for this tool on any of these days. Without it, a double click or
 * an impatient second try leaves the owner with duplicate requests to answer.
 * Requests for other days, by other people, or after the first one is closed
 * are unaffected.
 *
 * `borrowerId` is always ctx.user._id, passed by `request`; it is never an
 * argument from the client. Reading the tool's open loans through the index
 * also covers two identical requests sent at the same moment: Convex re-runs
 * the second one against the first one's row, and it fails here.
 */
async function assertNoOwnOpenRequest(
  ctx: MutationCtx,
  toolId: Id<"tools">,
  borrowerId: Id<"users">,
  range: DayRange,
): Promise<void> {
  for (const status of OPEN_LOAN_STATUSES) {
    const open = await ctx.db
      .query("loans")
      .withIndex("by_tool", (q) => q.eq("toolId", toolId).eq("status", status))
      .collect();
    const mine = open.some(
      (loan) => loan.borrowerId === borrowerId && rangesOverlap(loan, range),
    );
    if (mine) {
      fail(
        "CONFLICT",
        "You already have a request for this tool on some of those days. Check My requests.",
      );
    }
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
    const now = Date.now();
    validateLoanDates(range, now);
    // Checked before the tool-wide rules so the caller is told the real
    // reason ("you already asked") rather than a generic "already booked".
    await assertNoOwnOpenRequest(ctx, tool._id, ctx.user._id, range);
    await assertToolCanBeBooked(ctx, tool._id, range, now);

    const loanId = await ctx.db.insert("loans", {
      toolId: tool._id,
      borrowerId: ctx.user._id,
      ownerId: tool.ownerId,
      ...range,
      status: "requested",
    });

    // Tell the owner. This is the one notification that does not come from a
    // status change, so it is queued here rather than in transitionLoan. The
    // actor is "borrower" because the caller just became this loan's
    // borrower; it is not read from the arguments.
    await scheduleLoanNotification(ctx, {
      loanId,
      type: "request_created",
      actedBy: "borrower",
      toolName: tool.name,
    });
    return loanId;
  },
});

/**
 * Owner accepts a request.
 *
 * The booking rules are checked again here, not only in `request`, because
 * the world can change while a request is pending:
 *   - two neighbors can both ask for the same days while nothing is approved
 *     yet; both requests are valid then, and only the first approval may win;
 *   - an earlier loan can become overdue after this request was made, and the
 *     owner must not promise a tool they do not have back.
 */
export const approve = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loan = await requireLoanOwner(ctx, args.loanId);
    // Only a loan that can still be approved is checked for date clashes, so
    // approving e.g. a declined loan reports INVALID_STATE, not CONFLICT.
    if (canTransition(loan.status, "approved")) {
      await assertToolCanBeBooked(ctx, loan.toolId, loan, Date.now());
    }
    await transitionLoan(ctx, loan, "approved", "owner");
    return null;
  },
});

/** Owner turns a request down. */
export const decline = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loan = await requireLoanOwner(ctx, args.loanId);
    await transitionLoan(ctx, loan, "declined", "owner");
    return null;
  },
});

/**
 * Call a loan off. Who may do it depends on where the loan stands:
 *
 *   requested  the borrower only (withdrawing their own request). The owner's
 *              way of saying no is `decline`, which is recorded differently.
 *   approved   the borrower or the owner, and only before the loan has
 *              started. Until then it is a booking and either side can back
 *              out; the days become free for others at once, because
 *              availability is derived from approved loans.
 *
 * Once the loan has started the tool is with the borrower, and the only way
 * to close the loan is the owner confirming it came back (markReturned).
 * Letting either party "cancel" at that point would end the obligation, and
 * the overdue block on the tool, without the tool being returned.
 *
 * "Started" is dayHasBegun(startDate), the same function markReturned uses,
 * so at any moment an approved loan can be either cancelled or returned,
 * never both and never neither.
 *
 * Order of the checks: who you are comes first (an outsider is told
 * FORBIDDEN, never the loan's state), then the date, then the state machine.
 */
export const cancel = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { loan, party } = await requireLoanParty(ctx, args.loanId);
    if (loan.status === "requested" && party !== "borrower") {
      fail(
        "FORBIDDEN",
        "Only the person who made this request can withdraw it. As the owner, decline it instead.",
      );
    }
    if (
      loan.status === "approved" &&
      dayHasBegun(loan.startDate, Date.now())
    ) {
      fail(
        "CONFLICT",
        `This loan has already started (on ${loan.startDate}), so it can no longer be cancelled. It ends when the owner marks the tool as returned.`,
      );
    }
    await transitionLoan(ctx, loan, "cancelled", party);
    return null;
  },
});

/**
 * Owner confirms the tool came back. Owner only, by decision: the owner is
 * the one who physically receives the tool, so only they can attest to it. If
 * the borrower could do this, the person with a reason to end the obligation
 * (and the overdue reminders) could do so without returning anything.
 *
 * It is refused before the loan's start date: a tool that has not gone out
 * cannot have come back, and "returned" is final. The UI hides the button
 * until then, but that only keeps honest users from a dead end; this check is
 * what stops the call. "Started" is dayHasBegun(startDate): it is refused
 * only while the start date has not begun in any time zone. Until that
 * moment the way out of an approved loan is `cancel`.
 */
export const markReturned = userMutation({
  args: { loanId: v.id("loans") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const loan = await requireLoanOwner(ctx, args.loanId);
    // Checked only for a loan that could otherwise be returned, so a loan in
    // the wrong status still reports INVALID_STATE (as with approve).
    if (
      canTransition(loan.status, "returned") &&
      !dayHasBegun(loan.startDate, Date.now())
    ) {
      fail(
        "CONFLICT",
        `This loan has not started yet (it starts on ${loan.startDate}), so there is nothing to mark as returned.`,
      );
    }
    await transitionLoan(ctx, loan, "returned", "owner");
    return null;
  },
});

// ---------------------------------------------------------------------------
// Queries
//
// Each one returns exactly what its view shows. The other party appears as a
// display name only; emails and user ids are not in any of these results.
// toolName is null when the listing has since been removed.
// ---------------------------------------------------------------------------

/** Requests the caller has made to borrow. "Mine" is ctx.user. */
export const myRequests = userQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("loans"),
      toolName: v.union(v.string(), v.null()),
      ownerName: v.string(),
      startDate: v.string(),
      endDate: v.string(),
      status: loanStatusValidator,
      // Only on a cancelled loan: who cancelled it, as a role.
      ...cancelledByField,
      // What the automation sent the caller about this loan.
      activity: v.array(activityValidator),
    }),
  ),
  handler: async (ctx) => {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", ctx.user._id))
      .order("desc")
      .take(LIST_LIMIT);
    const tools = await toolsById(
      ctx,
      loans.map((loan) => loan.toolId),
    );
    const owners = await usersById(
      ctx,
      loans.map((loan) => loan.ownerId),
    );
    // These are the caller's own requests, so they look as the borrower.
    const activity = await activityByLoan(
      ctx,
      loans.map((loan) => loan._id),
      "borrower",
    );
    return loans.map((loan) => ({
      _id: loan._id,
      toolName: tools.get(loan.toolId)?.name ?? null,
      ownerName: displayName(owners.get(loan.ownerId)),
      startDate: loan.startDate,
      endDate: loan.endDate,
      status: loan.status,
      ...cancelledByOf(loan),
      activity: activity.get(loan._id) ?? [],
    }));
  },
});

/** Requests other people have made for the caller's tools. */
export const incoming = userQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("loans"),
      toolName: v.union(v.string(), v.null()),
      borrowerName: v.string(),
      startDate: v.string(),
      endDate: v.string(),
      status: loanStatusValidator,
      // Only on a cancelled loan: who cancelled it, as a role.
      ...cancelledByField,
      // What the automation sent the caller, and whether overdue reminders
      // went out to the borrower.
      activity: v.array(activityValidator),
    }),
  ),
  handler: async (ctx) => {
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", ctx.user._id))
      .order("desc")
      .take(LIST_LIMIT);
    const tools = await toolsById(
      ctx,
      loans.map((loan) => loan.toolId),
    );
    const borrowers = await usersById(
      ctx,
      loans.map((loan) => loan.borrowerId),
    );
    // These are loans of the caller's own tools, so they look as the owner.
    const activity = await activityByLoan(
      ctx,
      loans.map((loan) => loan._id),
      "owner",
    );
    return loans.map((loan) => ({
      _id: loan._id,
      toolName: tools.get(loan.toolId)?.name ?? null,
      borrowerName: displayName(borrowers.get(loan.borrowerId)),
      startDate: loan.startDate,
      endDate: loan.endDate,
      status: loan.status,
      ...cancelledByOf(loan),
      activity: activity.get(loan._id) ?? [],
    }));
  },
});

/**
 * Every loan, for admins. adminQuery rejects everyone else before this
 * handler runs. Even the admin view shows names only: overseeing loans does
 * not require anyone's email.
 */
export const listAll = adminQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("loans"),
      toolName: v.union(v.string(), v.null()),
      ownerName: v.string(),
      borrowerName: v.string(),
      startDate: v.string(),
      endDate: v.string(),
      status: loanStatusValidator,
      // Only on a cancelled loan: who cancelled it, as a role.
      ...cancelledByField,
      // Everything the automation did for this loan, with reasons.
      activity: v.array(activityValidator),
    }),
  ),
  handler: async (ctx) => {
    const loans = await ctx.db.query("loans").order("desc").take(LIST_LIMIT);
    const tools = await toolsById(
      ctx,
      loans.map((loan) => loan.toolId),
    );
    const people = await usersById(
      ctx,
      loans.flatMap((loan) => [loan.ownerId, loan.borrowerId]),
    );
    const activity = await activityByLoan(
      ctx,
      loans.map((loan) => loan._id),
      "admin",
    );
    return loans.map((loan) => ({
      _id: loan._id,
      toolName: tools.get(loan.toolId)?.name ?? null,
      ownerName: displayName(people.get(loan.ownerId)),
      borrowerName: displayName(people.get(loan.borrowerId)),
      startDate: loan.startDate,
      endDate: loan.endDate,
      status: loan.status,
      ...cancelledByOf(loan),
      activity: activity.get(loan._id) ?? [],
    }));
  },
});

// ---------------------------------------------------------------------------
// Navigation badges
// ---------------------------------------------------------------------------

/**
 * The two numbers shown next to the nav items, for the caller only:
 *
 *   incomingPending  requests on my tools still waiting for my answer
 *   requestUpdates   my own requests whose status changed since I last opened
 *                    "My requests"
 *
 * How "seen" is tracked: the caller's users row stores requestsSeenAt, the
 * time they last had the My requests tab open, and every status change stamps
 * the loan with statusChangedAt (in transitionLoan). A request counts as an
 * update when it has left "requested" and changed after requestsSeenAt. Both
 * timestamps come from the server's clock inside mutations; the client never
 * supplies a time. Because it lives on the server, the badge is the same on
 * every device the user signs in from.
 *
 * It returns counts, not rows, so the navigation does not pull loan details
 * into every page.
 */
export const navCounts = userQuery({
  args: {},
  returns: v.object({
    incomingPending: v.number(),
    requestUpdates: v.number(),
  }),
  handler: async (ctx) => {
    const incoming = await ctx.db
      .query("loans")
      .withIndex("by_owner", (q) => q.eq("ownerId", ctx.user._id))
      .collect();
    const mine = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", ctx.user._id))
      .collect();
    const seenAt = ctx.user.requestsSeenAt ?? 0;
    return {
      incomingPending: incoming.filter((loan) => loan.status === "requested")
        .length,
      requestUpdates: mine.filter(
        (loan) =>
          loan.status !== "requested" &&
          (loan.statusChangedAt ?? loan._creationTime) > seenAt,
      ).length,
    };
  },
});

/**
 * Records that the caller is looking at "My requests" now. No arguments: it
 * can only ever mark the caller's own row, with the server's own clock.
 */
export const markRequestsSeen = userMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await ctx.db.patch("users", ctx.user._id, { requestsSeenAt: Date.now() });
    return null;
  },
});
