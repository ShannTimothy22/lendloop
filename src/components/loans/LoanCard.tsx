import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { InlineError, cardClass, mutedClass } from "@/components/ui/States";
import { formatDay, formatRange } from "@/lib/days";
import { LOAN_STATUS, type LoanStatus } from "@/lib/loanLabels";
import { isOverdue, loanPhase } from "@/lib/loanPhase";

export {
  byUrgency,
  canCancelBooking,
  isOverdue,
  loanPhase,
} from "@/lib/loanPhase";

/**
 * One loan, as shown in My requests, Incoming and the admin list. The people
 * line is passed in as text because each view names a different party, and
 * always by display name only.
 *
 * An approved loan that has not started yet gets a "Starts ..." badge next to
 * "Approved", so it cannot be mistaken for a tool that is already out.
 */
export function LoanCard({
  toolName,
  people,
  startDate,
  endDate,
  status,
  today,
  note,
  error = null,
  children,
}: {
  /** null when the listing has since been removed. */
  toolName: string | null;
  people: string;
  startDate: string;
  endDate: string;
  status: LoanStatus;
  /** The viewer's own date, from useToday. */
  today: string;
  note?: string;
  error?: string | null;
  /** Action buttons. */
  children?: ReactNode;
}) {
  const loan = { status, startDate, endDate };
  const { label, tone } = LOAN_STATUS[status];
  return (
    <li className={`${cardClass} space-y-3`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold break-words">
            {toolName ?? (
              <span className="text-zinc-500 italic">Removed listing</span>
            )}
          </h3>
          <p className={mutedClass}>
            {formatRange(startDate, endDate)} · {people}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isOverdue(loan, today) && <Badge tone="red">Overdue</Badge>}
          {loanPhase(loan, today) === "upcoming" && (
            <Badge tone="gray">Starts {formatDay(startDate)}</Badge>
          )}
          <Badge tone={tone}>{label}</Badge>
        </div>
      </div>
      {note && <p className={mutedClass}>{note}</p>}
      <InlineError message={error} />
      {/* empty:hidden: a view may pass conditions that all render nothing
          (a closed or upcoming loan has no actions); don't leave a gap. */}
      <div className="flex flex-wrap justify-end gap-3 empty:hidden">
        {children}
      </div>
    </li>
  );
}
