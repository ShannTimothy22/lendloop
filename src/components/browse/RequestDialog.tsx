"use client";

import { useMutation } from "convex/react";
import Link from "next/link";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import { MAX_LOAN_DAYS } from "../../../convex/limits";
import { Button, buttonClass } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { InlineError, mutedClass } from "@/components/ui/States";
import { formatRange } from "@/lib/days";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { DateRangePicker, type Selection } from "./DateRangePicker";
import type { BoardTool } from "./ToolCard";

/**
 * "Request to borrow" for one tool. It sends the tool id and the two dates
 * and nothing else: who is asking comes from the session on the server.
 */
export function RequestDialog({
  tool,
  today,
  onClose,
}: {
  tool: BoardTool | null;
  today: string | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={tool !== null}
      onClose={onClose}
      title={tool ? `Borrow “${tool.name}”` : "Borrow"}
    >
      {/* Keyed by tool so the picked dates reset when another tool is opened. */}
      {tool && today !== null && (
        <RequestForm key={tool._id} tool={tool} today={today} onClose={onClose} />
      )}
    </Dialog>
  );
}

function RequestForm({
  tool,
  today,
  onClose,
}: {
  tool: BoardTool;
  today: string;
  onClose: () => void;
}) {
  const requestLoan = useMutation(api.loans.request);
  const { pending, error, run, clearError } = useAsyncAction();
  const [selection, setSelection] = useState<Selection>({
    start: null,
    end: null,
  });
  const [sent, setSent] = useState<string | null>(null);

  if (sent !== null) {
    return (
      <div className="space-y-4">
        <p role="status" className="text-sm">
          Request sent to {tool.ownerName} for {sent}. You&apos;ll see their
          answer under My requests.
        </p>
        <div className="flex flex-wrap justify-end gap-3">
          <Link href="/requests" className={buttonClass("secondary")}>
            View my requests
          </Link>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    );
  }

  const { start, end } = selection;
  const complete = start !== null && end !== null;

  async function submit() {
    if (start === null || end === null) return;
    const ok = await run("request", () =>
      requestLoan({ toolId: tool._id, startDate: start, endDate: end }),
    );
    if (ok) setSent(formatRange(start, end));
  }

  return (
    <div className="space-y-4">
      <p className={mutedClass}>
        Pick the first and last day you need it. Up to {MAX_LOAN_DAYS} days;
        {" "}
        {tool.ownerName} decides whether to approve.
      </p>
      <DateRangePicker
        today={today}
        bookedRanges={tool.bookedRanges}
        ownRanges={tool.myOpenRequests}
        maxDays={MAX_LOAN_DAYS}
        value={selection}
        onChange={(next) => {
          clearError();
          setSelection(next);
        }}
      />
      <InlineError message={error} />
      <div className="flex flex-wrap justify-end gap-3">
        <Button onClick={onClose} disabled={pending !== null}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={submit}
          disabled={!complete}
          pending={pending !== null}
          pendingLabel="Sending…"
        >
          Send request
        </Button>
      </div>
    </div>
  );
}
