// The ONE place a loan's status is allowed to change.
//
// A loan is a small state machine. Writing `status` from several mutations
// would mean every one of them has to remember which changes are legal, and a
// single forgotten check would let, say, a declined loan be marked returned.
// Instead the legal changes are data (LOAN_TRANSITIONS) and every mutation
// goes through transitionLoan, which is also where side effects that must
// happen on every status change get attached exactly once.

import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { fail } from "./functions";

export type LoanStatus = Doc<"loans">["status"];

/**
 * In what capacity the caller is changing the loan. It is a required argument
 * of transitionLoan so that every mutation has to say it, and each one
 * derives it from the authenticated caller (requireLoanOwner means "owner",
 * requireLoanParty reports which party, an admin removing a listing is
 * "admin"). It is never read from what the client sent.
 */
export type LoanActor = NonNullable<Doc<"loans">["cancelledBy"]>;

/**
 * Every allowed status change. Anything not listed is illegal.
 * declined, cancelled and returned are final: nothing leads out of them.
 *
 * approved -> cancelled exists so a booking can be called off before the tool
 * changes hands. The table only says the change is possible; that it is
 * limited to the two parties and to the time before the start date is checked
 * in loans.cancel.
 */
export const LOAN_TRANSITIONS: Record<LoanStatus, readonly LoanStatus[]> = {
  requested: ["approved", "declined", "cancelled"],
  approved: ["returned", "cancelled"],
  declined: [],
  cancelled: [],
  returned: [],
};

/** Statuses in which a loan still ties up its tool. */
export const OPEN_LOAN_STATUSES = ["requested", "approved"] as const;

export function canTransition(from: LoanStatus, to: LoanStatus): boolean {
  return LOAN_TRANSITIONS[from].includes(to);
}

/**
 * Moves a loan to a new status, or throws INVALID_STATE.
 *
 * This checks only the state machine. WHO may make the change is checked by
 * the calling mutation before it gets here (requireLoanOwner /
 * requireLoanParty in convex/functions.ts), and that mutation passes the
 * result on as `actor`.
 *
 * The check and the write happen in the same Convex mutation, which is a
 * serializable transaction: if two requests try to change the same loan at
 * once, one is retried against the updated row and then fails the check.
 */
export async function transitionLoan(
  ctx: MutationCtx,
  loan: Doc<"loans">,
  to: LoanStatus,
  actor: LoanActor,
): Promise<void> {
  if (!canTransition(loan.status, to)) {
    fail(
      "INVALID_STATE",
      `A loan that is ${loan.status} cannot become ${to}.`,
    );
  }
  await ctx.db.patch("loans", loan._id, {
    status: to,
    statusChangedAt: Date.now(),
    // Recorded only for a cancellation, where it is not obvious from the
    // status who ended the loan.
    ...(to === "cancelled" ? { cancelledBy: actor } : {}),
  });

  // TODO(n8n-step): the single hook for the request-notification workflow.
  // Schedule the signed webhook here (ctx.scheduler.runAfter(0, ...)) with
  // { loanId, from: loan.status, to }, so every status change notifies the
  // right party and no mutation can forget to. The same code resolves the
  // recipient and, when their users row has no verified email, records an
  // automationEvents row with status "skipped" and reason "NO_VERIFIED_EMAIL"
  // instead of calling n8n. (The initial "requested" notification is the one
  // case that does not pass through here; loans.request has its own note.)
}
