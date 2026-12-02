import type { LoanStatus } from "./loanLabels";

export type DatedLoan = {
  status: LoanStatus;
  startDate: string;
  endDate: string;
};

/**
 * Where a loan stands for the person looking at it. "approved" alone is not
 * enough: an approved loan for next week is a booking, not a tool that is
 * out. `today` is the viewer's own date (useToday); it only decides wording
 * and order here. What the server allows is decided by the server.
 *
 *   waiting   requested, needs the owner's answer
 *   active    approved and the start date has arrived (includes overdue)
 *   upcoming  approved, but it has not started yet
 *   closed    declined, cancelled or returned
 */
export type LoanPhase = "waiting" | "active" | "upcoming" | "closed";

export function loanPhase(loan: DatedLoan, today: string): LoanPhase {
  if (loan.status === "requested") return "waiting";
  if (loan.status !== "approved") return "closed";
  return loan.startDate <= today ? "active" : "upcoming";
}

/** An approved loan whose last day has passed and that is not returned. */
export function isOverdue(loan: DatedLoan, today: string): boolean {
  return loan.status === "approved" && loan.endDate < today;
}

/**
 * Can an approved loan still be called off? Only until its start date has
 * begun anywhere on Earth, which is the server's rule (loans.cancel). So this
 * takes the furthest-ahead date (useLatestToday), not the viewer's own: in
 * the last hours before the start date the card still reads "Starts ...",
 * but the server would refuse, and the button should not be offered.
 *
 * This only decides whether to draw the button. The server decides whether
 * the cancellation happens.
 */
export function canCancelBooking(
  loan: DatedLoan,
  latestToday: string | null,
): boolean {
  return (
    loan.status === "approved" &&
    latestToday !== null &&
    loan.startDate > latestToday
  );
}

const PHASE_ORDER: Record<LoanPhase, number> = {
  waiting: 0,
  active: 1,
  upcoming: 2,
  closed: 3,
};

/** Waiting for an answer first, then active, then upcoming, then closed. */
export function byUrgency<T extends DatedLoan>(loans: T[], today: string): T[] {
  // Array.prototype.sort is stable, so the server's newest-first order is
  // kept within each group.
  return [...loans].sort(
    (a, b) =>
      PHASE_ORDER[loanPhase(a, today)] - PHASE_ORDER[loanPhase(b, today)],
  );
}
