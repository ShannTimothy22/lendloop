"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useUserQuery } from "@/components/CurrentUserProvider";
import { Button, buttonClass } from "@/components/ui/Button";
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

export type MyRequest = FunctionReturnType<
  typeof api.loans.myRequests
>[number];

export function RequestsView() {
  // "Mine" is decided by the server from the session; nothing is sent.
  const requests = useUserQuery(api.loans.myRequests);
  const today = useToday();

  // Having this tab open is what "seen" means. Whenever there is something
  // unseen while it is open (on arrival, or because an owner answers while
  // you are looking at the list), tell the server, which stamps your users
  // row with its own clock and brings the nav badge back to zero. Nothing is
  // sent when there is nothing new, so this does not write on every visit.
  const unseen = useUserQuery(api.loans.navCounts)?.requestUpdates ?? 0;
  const markSeen = useMutation(api.loans.markRequestsSeen);
  useEffect(() => {
    if (unseen > 0) {
      // If this fails the badge simply stays until the next visit.
      markSeen().catch(() => {});
    }
  }, [unseen, markSeen]);

  return (
    <>
      <PageHeading title="My requests">
        Tools you have asked to borrow, and what their owners said.
      </PageHeading>
      <RequestsList requests={requests} today={today} />
    </>
  );
}

export function RequestsList({
  requests,
  today,
}: {
  requests: MyRequest[] | undefined;
  today: string | null;
}) {
  if (requests === undefined || today === null) {
    return <LoadingRows />;
  }
  if (requests.length === 0) {
    return (
      <EmptyState
        title="You haven't requested anything yet"
        action={
          <Link href="/browse" className={buttonClass("primary")}>
            Browse tools
          </Link>
        }
      >
        Find something on the board and ask for the days you need.
      </EmptyState>
    );
  }
  return (
    <ul className="space-y-3">
      {byUrgency(requests, today).map((request) => (
        <RequestRow key={request._id} request={request} today={today} />
      ))}
    </ul>
  );
}

function noteFor(
  request: MyRequest,
  today: string,
  canCancel: boolean,
): string {
  switch (request.status) {
    case "requested":
      return `Waiting for ${request.ownerName} to answer.`;
    case "approved":
      if (isOverdue(request, today)) {
        return `This was due back on ${formatDay(request.endDate)}. Please return it to ${request.ownerName}.`;
      }
      // Approved is not the same as "you have it": before the start date it
      // is a booking.
      if (loanPhase(request, today) === "upcoming") {
        const starts = `Starts ${formatDay(request.startDate)}. Arrange pickup with ${request.ownerName}.`;
        return canCancel
          ? starts
          : `${starts} It is too close to the start to cancel here.`;
      }
      return `With you until ${formatDay(request.endDate)}. Return it to ${request.ownerName} by then.`;
    case "declined":
      return `${request.ownerName} declined this request.`;
    case "cancelled":
      return cancelledNote(request.cancelledBy, "borrower", {
        owner: request.ownerName,
      });
    case "returned":
      return `Returned. ${request.ownerName} confirmed they have it back.`;
  }
}

function RequestRow({ request, today }: { request: MyRequest; today: string }) {
  const cancelLoan = useMutation(api.loans.cancel);
  const cancel = useAsyncAction();
  const [confirming, setConfirming] = useState(false);
  const isBooking = request.status === "approved";
  const canCancelThisBooking = canCancelBooking(request, useLatestToday());
  const what = isBooking ? "booking" : "request";

  return (
    <LoanCard
      toolName={request.toolName}
      people={`Lent by ${request.ownerName}`}
      startDate={request.startDate}
      endDate={request.endDate}
      status={request.status}
      today={today}
      note={noteFor(request, today, canCancelThisBooking)}
      activity={describeAll(request.activity, { viewer: "borrower", today })}
    >
      {/* Offered while pending, and for an approved booking until it starts.
          The server enforces both: loans.cancel refuses a loan that has
          started (CONFLICT) or is closed (INVALID_STATE), whatever is drawn
          here. */}
      {(request.status === "requested" || canCancelThisBooking) && (
        <>
          <Button
            variant="danger"
            onClick={() => {
              cancel.clearError();
              setConfirming(true);
            }}
          >
            Cancel {what}
          </Button>
          <ConfirmDialog
            open={confirming}
            title={`Cancel this ${what}?`}
            confirmLabel={`Cancel ${what}`}
            pendingLabel="Cancelling…"
            pending={cancel.pending !== null}
            error={cancel.error}
            onCancel={() => setConfirming(false)}
            onConfirm={() =>
              cancel.run("cancel", () => cancelLoan({ loanId: request._id }))
            }
          >
            {isBooking ? (
              <>
                {request.ownerName} approved this for{" "}
                {formatRange(request.startDate, request.endDate)}. If you
                cancel, those days are open to other neighbors again. This
                can&apos;t be undone; you would have to ask again.
              </>
            ) : (
              <>
                {request.ownerName} will no longer see it as waiting for an
                answer. You can always send a new request.
              </>
            )}
          </ConfirmDialog>
        </>
      )}
    </LoanCard>
  );
}
