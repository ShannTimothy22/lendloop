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
import { formatDay } from "@/lib/days";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { useToday } from "@/lib/useToday";
import { LoanCard, byUrgency, isOverdue } from "./LoanCard";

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
      {byUrgency(requests).map((request) => (
        <RequestRow key={request._id} request={request} today={today} />
      ))}
    </ul>
  );
}

function noteFor(request: MyRequest, today: string): string {
  switch (request.status) {
    case "requested":
      return `Waiting for ${request.ownerName} to answer.`;
    case "approved":
      return isOverdue(request, today)
        ? `This was due back on ${formatDay(request.endDate)}. Please return it to ${request.ownerName}.`
        : `Approved. Arrange pickup with ${request.ownerName}; due back ${formatDay(request.endDate)}.`;
    case "declined":
      return `${request.ownerName} declined this request.`;
    case "cancelled":
      return "This request was cancelled.";
    case "returned":
      return `Returned. ${request.ownerName} confirmed they have it back.`;
  }
}

function RequestRow({ request, today }: { request: MyRequest; today: string }) {
  const cancelLoan = useMutation(api.loans.cancel);
  const cancel = useAsyncAction();
  const [confirming, setConfirming] = useState(false);

  return (
    <LoanCard
      toolName={request.toolName}
      people={`Lent by ${request.ownerName}`}
      startDate={request.startDate}
      endDate={request.endDate}
      status={request.status}
      overdue={isOverdue(request, today)}
      note={noteFor(request, today)}
    >
      {/* Offered only while pending. The server enforces the same rule: a
          request that is no longer pending cannot be cancelled. */}
      {request.status === "requested" && (
        <>
          <Button
            variant="danger"
            onClick={() => {
              cancel.clearError();
              setConfirming(true);
            }}
          >
            Cancel request
          </Button>
          <ConfirmDialog
            open={confirming}
            title="Cancel this request?"
            confirmLabel="Cancel request"
            pendingLabel="Cancelling…"
            pending={cancel.pending !== null}
            error={cancel.error}
            onCancel={() => setConfirming(false)}
            onConfirm={() =>
              cancel.run("cancel", () => cancelLoan({ loanId: request._id }))
            }
          >
            {request.ownerName} will no longer see it as waiting for an answer.
            You can always send a new request.
          </ConfirmDialog>
        </>
      )}
    </LoanCard>
  );
}
