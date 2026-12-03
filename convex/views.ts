// Shared read helpers for the list queries (tools.list, loans.incoming, ...).
// Nothing here is a Convex function; these only shape data for queries.

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import {
  automationEventTypeValidator,
  automationStatusValidator,
  loanActorValidator,
} from "./schema";

export const dayRangeValidator = v.object({
  startDate: v.string(),
  endDate: v.string(),
});

/**
 * "booked" means the tool has an approved loan that has not been returned.
 *
 * Availability is derived from loan status only, never from the current time.
 * A Convex query is re-run when the data it read changes, not when the clock
 * moves, so a status based on "today" would go stale at midnight without
 * anyone noticing. The booked date ranges are returned alongside, and the
 * client can say "on loan now" or "booked from the 20th" using its own clock.
 */
export const availabilityValidator = v.union(
  v.literal("available"),
  v.literal("booked"),
);

type DayRange = { startDate: string; endDate: string };

export function availabilityOf(bookedRanges: DayRange[]) {
  return bookedRanges.length > 0 ? ("booked" as const) : ("available" as const);
}

/**
 * Date ranges of approved (not yet returned) loans, per tool, earliest first.
 * One index range read, shared by every tool in the list. Only the dates are
 * kept: who is borrowing is not part of any tool listing.
 */
export async function bookedRangesByTool(
  ctx: QueryCtx,
): Promise<Map<Id<"tools">, DayRange[]>> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_status", (q) => q.eq("status", "approved"))
    .collect();
  const byTool = new Map<Id<"tools">, DayRange[]>();
  for (const loan of approved) {
    const ranges = byTool.get(loan.toolId) ?? [];
    ranges.push({ startDate: loan.startDate, endDate: loan.endDate });
    byTool.set(loan.toolId, ranges);
  }
  for (const ranges of byTool.values()) {
    ranges.sort((a, b) => a.startDate.localeCompare(b.startDate));
  }
  return byTool;
}

export const ownRequestValidator = v.object({
  startDate: v.string(),
  endDate: v.string(),
  status: v.union(v.literal("requested"), v.literal("approved")),
});

type OwnRequest = DayRange & { status: "requested" | "approved" };

/**
 * The given user's own open requests (requested or approved), per tool,
 * earliest first. Read through the by_borrower index, so the only loans ever
 * loaded are that user's: other borrowers' requests cannot end up in the
 * result by mistake. Callers pass ctx.user._id, never an id from the client.
 */
export async function ownOpenRequestsByTool(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<Map<Id<"tools">, OwnRequest[]>> {
  const mine = await ctx.db
    .query("loans")
    .withIndex("by_borrower", (q) => q.eq("borrowerId", userId))
    .collect();
  const byTool = new Map<Id<"tools">, OwnRequest[]>();
  for (const loan of mine) {
    if (loan.status !== "requested" && loan.status !== "approved") {
      continue;
    }
    const requests = byTool.get(loan.toolId) ?? [];
    requests.push({
      startDate: loan.startDate,
      endDate: loan.endDate,
      status: loan.status,
    });
    byTool.set(loan.toolId, requests);
  }
  for (const requests of byTool.values()) {
    requests.sort((a, b) => a.startDate.localeCompare(b.startDate));
  }
  return byTool;
}

/** Loads each distinct user once. */
export async function usersById(
  ctx: QueryCtx,
  ids: Iterable<Id<"users">>,
): Promise<Map<Id<"users">, Doc<"users">>> {
  const unique = [...new Set(ids)];
  const docs = await Promise.all(unique.map((id) => ctx.db.get("users", id)));
  const byId = new Map<Id<"users">, Doc<"users">>();
  docs.forEach((doc) => doc && byId.set(doc._id, doc));
  return byId;
}

/** Loads each distinct tool once. A removed tool is simply absent. */
export async function toolsById(
  ctx: QueryCtx,
  ids: Iterable<Id<"tools">>,
): Promise<Map<Id<"tools">, Doc<"tools">>> {
  const unique = [...new Set(ids)];
  const docs = await Promise.all(unique.map((id) => ctx.db.get("tools", id)));
  const byId = new Map<Id<"tools">, Doc<"tools">>();
  docs.forEach((doc) => doc && byId.set(doc._id, doc));
  return byId;
}

/**
 * The only thing queries expose about another user is a display name (and,
 * for lenders, the trusted badge). Email and tokenIdentifier never leave the
 * users table through a list query.
 */
export function displayName(user: Doc<"users"> | undefined): string {
  return user?.name ?? "Unknown neighbor";
}

// ---------------------------------------------------------------------------
// Who cancelled a loan
// ---------------------------------------------------------------------------

/** The field the three loan lists return for a cancelled loan. */
export const cancelledByField = { cancelledBy: v.optional(loanActorValidator) };

/**
 * Who cancelled this loan, as the lists show it: "borrower", "owner" or
 * "admin", and only on a loan that is cancelled.
 *
 * It is a role, not a person. The borrower and the owner are already named
 * on the card of everyone who can see the loan, so "the owner cancelled"
 * tells nobody anything new about who is involved. "admin" stays just that:
 * a neighbor whose request was cancelled when a listing was removed has no
 * need to know which admin did it, and no query here would tell them.
 *
 * The value was written by transitionLoan from who was calling; it is never
 * taken from an argument (cancelledBy.test.ts). A loan cancelled before this
 * was recorded has none, and then the field is simply absent.
 */
export function cancelledByOf(
  loan: Doc<"loans">,
): { cancelledBy?: Doc<"loans">["cancelledBy"] } {
  return loan.status === "cancelled" && loan.cancelledBy !== undefined
    ? { cancelledBy: loan.cancelledBy }
    : {};
}

// ---------------------------------------------------------------------------
// Automation activity on a loan
// ---------------------------------------------------------------------------

/** One line of "what the automation did" on a loan card. */
export const activityValidator = v.object({
  type: automationEventTypeValidator,
  status: automationStatusValidator,
  reason: v.optional(v.string()),
  // Present (and true) only on a message that failed first and went out on
  // a later attempt.
  deliveredOnRetry: v.optional(v.boolean()),
  // When it last changed (server clock).
  at: v.number(),
});

type Activity = {
  type: Doc<"automationEvents">["type"];
  status: Doc<"automationEvents">["status"];
  reason?: string;
  deliveredOnRetry?: boolean;
  at: number;
};

/** In what capacity the caller is looking at the loan. */
export type LoanViewer = "borrower" | "owner" | "admin";

const ACTIVITY_PER_LOAN = 3;

/**
 * What one viewer may see of one event, or null for "nothing".
 *
 * An event is about a message to one party, so it is not simply shown to
 * everyone on the loan: that would tell each side things about the other's
 * account, such as that their neighbor has no verified email.
 *
 *   admin     everything, with the reason.
 *   borrower  events addressed to the borrower.
 *   owner     events addressed to the owner, plus overdue reminders (sent to
 *             the borrower): the owner is the one waiting for the tool, so
 *             whether a reminder went out concerns them. Why one did not go
 *             out is about the borrower's account and is withheld.
 *
 * Two further cuts for the parties: an event skipped because notifications
 * are not set up is the operator's business and is not shown at all, and the
 * only reason passed on is NO_VERIFIED_EMAIL on the viewer's own events,
 * because that is the one they can do something about. Technical codes
 * (HTTP_503 and the like) go to admins only.
 *
 * "Delivered on retry" follows the event: whoever may see the event sees
 * that it took a second attempt. It says nothing about why the first failed.
 *
 * A failed n8n run (workflow_error) is never loan activity, for anyone, even
 * when it is linked to the loan: it is about the machinery, not about a
 * message to a person. It has its own place in the admin's problem list.
 */
function activityFor(
  event: Doc<"automationEvents">,
  viewer: LoanViewer,
): Activity | null {
  if (event.type === "workflow_error") {
    return null;
  }
  const base = {
    type: event.type,
    status: event.status,
    at: event.updatedAt,
    ...(event.status === "sent" && event.deliveredOnRetry === true
      ? { deliveredOnRetry: true }
      : {}),
  };
  if (viewer === "admin") {
    return event.reason === undefined ? base : { ...base, reason: event.reason };
  }
  const mine = event.recipient === viewer;
  const reminderSeenByOwner =
    viewer === "owner" && event.type === "overdue_reminder";
  if (!mine && !reminderSeenByOwner) {
    return null;
  }
  if (event.reason === "NOT_CONFIGURED" || event.reason === "INVALID_CONFIG") {
    return null;
  }
  return mine && event.reason === "NO_VERIFIED_EMAIL"
    ? { ...base, reason: event.reason }
    : base;
}

/**
 * The latest few events of each loan that this viewer may see, newest first.
 * `viewer` is fixed by the query that calls this (myRequests is the
 * borrower's view, incoming the owner's, listAll the admin's), each of which
 * has already limited the loans to the caller's own. It is never an argument
 * from the client.
 */
export async function activityByLoan(
  ctx: QueryCtx,
  loanIds: Id<"loans">[],
  viewer: LoanViewer,
): Promise<Map<Id<"loans">, Activity[]>> {
  const byLoan = new Map<Id<"loans">, Activity[]>();
  await Promise.all(
    loanIds.map(async (loanId) => {
      const events = await ctx.db
        .query("automationEvents")
        .withIndex("by_loan", (q) => q.eq("loanId", loanId))
        .collect();
      const visible = events
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map((event) => activityFor(event, viewer))
        .filter((item): item is Activity => item !== null)
        .slice(0, ACTIVITY_PER_LOAN);
      byLoan.set(loanId, visible);
    }),
  );
  return byLoan;
}
