"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useUserQuery } from "@/components/CurrentUserProvider";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import { EmptyState, LoadingRows, PageHeading } from "@/components/ui/States";
import { describeAll } from "@/lib/automationLabels";
import { formatDay, formatRange } from "@/lib/days";
import { cancelledNote } from "@/lib/loanLabels";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { useLatestToday, useToday } from "@/lib/useToday";
import {
  LoanCard,
  byUrgency,
  canCancelBooking,
  isOverdue,
  loanPhase,
} from "./LoanCard";

export type IncomingLoan = FunctionReturnType<
  typeof api.loans.incoming
>[number];

export function IncomingView() {
  const loans = useUserQuery(api.loans.incoming);
  const today = useToday();
  return (
    <>
      <PageHeading title="Incoming requests">
        Neighbors asking to borrow your tools. You decide, and you confirm when
        a tool is back.
      </PageHeading>
      <IncomingList loans={loans} today={today} />
    </>
  );
}

export function IncomingList({
  loans,
  today,
}: {
  loans: IncomingLoan[] | undefined;
  today: string | null;
}) {
  if (loans === undefined || today === null) {
    return <LoadingRows />;
  }
  if (loans.length === 0) {
    return (
      <EmptyState title="No requests yet">
        When a neighbor asks to borrow one of your tools, it shows up here.
      </EmptyState>
    );
  }
  return (
    <ul className="space-y-3">
      {byUrgency(loans, today).map((loan) => (
        <IncomingRow key={loan._id} loan={loan} today={today} />
      ))}
    </ul>
  );
}

function noteFor(
  loan: IncomingLoan,
  today: string,
  canCancel: boolean,
): string | undefined {
  if (loan.status === "requested") {
    return `${loan.borrowerName} is waiting for your answer.`;
  }
  if (loan.status === "cancelled") {
    return cancelledNote(loan.cancelledBy, "owner", {
      borrower: loan.borrowerName,
    });
  }
  if (isOverdue(loan, today)) {
    return `Due back on ${formatDay(loan.endDate)}. Nobody else can book this tool until you mark it returned.`;
  }
  if (loanPhase(loan, today) === "upcoming") {
    const booked = `Booked by ${loan.borrowerName} for ${formatRange(loan.startDate, loan.endDate)}.`;
    return canCancel
      ? booked
      : `${booked} It is too close to the start to cancel here.`;
  }
  if (loan.status === "approved") {
    return `With ${loan.borrowerName} until ${formatDay(loan.endDate)}. Mark it returned once you have it back.`;
  }
  return undefined;
}

function IncomingRow({ loan, today }: { loan: IncomingLoan; today: string }) {
  const approveLoan = useMutation(api.loans.approve);
  const declineLoan = useMutation(api.loans.decline);
  const markReturned = useMutation(api.loans.markReturned);
  const cancelLoan = useMutation(api.loans.cancel);
  // One action at a time per row; its error (for example "already booked for
  // some of those days" on approve) is shown on the row.
  const action = useAsyncAction();
  const decline = useAsyncAction();
  const returned = useAsyncAction();
  const cancel = useAsyncAction();
  const [confirming, setConfirming] = useState(false);
  const [confirmingReturn, setConfirmingReturn] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const canCancelThisBooking = canCancelBooking(loan, useLatestToday());
  const busy = action.pending !== null || decline.pending !== null;
  const args = { loanId: loan._id };

  return (
    <LoanCard
      toolName={loan.toolName}
      people={`Requested by ${loan.borrowerName}`}
      startDate={loan.startDate}
      endDate={loan.endDate}
      status={loan.status}
      today={today}
      note={noteFor(loan, today, canCancelThisBooking)}
      activity={describeAll(loan.activity, {
        viewer: "owner",
        today,
        otherName: loan.borrowerName,
      })}
      error={action.error}
    >
      {loan.status === "requested" && (
        <>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              decline.clearError();
              setConfirming(true);
            }}
          >
            Decline
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            pending={action.pending === "approve"}
            pendingLabel="Approving…"
            onClick={() => action.run("approve", () => approveLoan(args))}
          >
            Approve
          </Button>
          <ConfirmDialog
            open={confirming}
            title="Decline this request?"
            confirmLabel="Decline request"
            pendingLabel="Declining…"
            pending={decline.pending !== null}
            error={decline.error}
            onCancel={() => setConfirming(false)}
            onConfirm={() => decline.run("decline", () => declineLoan(args))}
          >
            {loan.borrowerName} will be told no. A declined request can&apos;t
            be reopened; they would have to ask again.
          </ConfirmDialog>
        </>
      )}
      {/* An approved booking can be called off until it starts. After that
          the tool is out, and the only way to close the loan is "Mark as
          returned" below. The server draws the same line (loans.cancel
          answers CONFLICT once the loan has started), so the two buttons
          never apply to the same loan at the same time. */}
      {canCancelThisBooking && (
        <>
          <Button
            variant="danger"
            onClick={() => {
              cancel.clearError();
              setConfirmingCancel(true);
            }}
          >
            Cancel booking
          </Button>
          <ConfirmDialog
            open={confirmingCancel}
            title="Cancel this booking?"
            confirmLabel="Cancel booking"
            pendingLabel="Cancelling…"
            pending={cancel.pending !== null}
            error={cancel.error}
            onCancel={() => setConfirmingCancel(false)}
            onConfirm={() => cancel.run("cancel", () => cancelLoan(args))}
          >
            {loan.borrowerName} is counting on{" "}
            {loan.toolName ? `“${loan.toolName}”` : "the tool"} for{" "}
            {formatRange(loan.startDate, loan.endDate)}. This can&apos;t be
            undone; they would have to ask again.
          </ConfirmDialog>
        </>
      )}
      {/* Offered only once the loan has started: before that the tool has
          not gone out, so there is nothing to return. The server refuses the
          call before the start date too; hiding the button is not the rule. */}
      {loanPhase(loan, today) === "active" && (
        <>
          <Button
            variant="primary"
            onClick={() => {
              returned.clearError();
              setConfirmingReturn(true);
            }}
          >
            Mark as returned
          </Button>
          {/* Not destructive, but final: "returned" has no way back, and it
              reopens the tool for booking. So it asks first. */}
          <ConfirmDialog
            open={confirmingReturn}
            title="Do you have it back?"
            confirmLabel="Yes, mark as returned"
            pendingLabel="Saving…"
            cancelLabel="Not yet"
            confirmVariant="primary"
            pending={returned.pending !== null}
            error={returned.error}
            onCancel={() => setConfirmingReturn(false)}
            onConfirm={() =>
              returned.run("returned", () => markReturned(args))
            }
          >
            Only confirm once {loan.borrowerName} has given{" "}
            {loan.toolName ? `“${loan.toolName}”` : "the tool"} back. This
            closes the loan and can&apos;t be undone, and neighbors can book
            the tool again.
          </ConfirmDialog>
        </>
      )}
    </LoanCard>
  );
}
