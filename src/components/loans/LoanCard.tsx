import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { InlineError, cardClass, mutedClass } from "@/components/ui/States";
import { formatRange } from "@/lib/days";
import { LOAN_STATUS, type LoanStatus } from "@/lib/loanLabels";

/** Pending first, then active loans, then everything that is closed. */
const ORDER: Record<LoanStatus, number> = {
  requested: 0,
  approved: 1,
  returned: 2,
  declined: 2,
  cancelled: 2,
};

export function byUrgency<T extends { status: LoanStatus }>(loans: T[]): T[] {
  // Array.prototype.sort is stable, so the server's newest-first order is
  // kept within each group.
  return [...loans].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
}

/** An approved loan whose last day has passed and that is not returned. */
export function isOverdue(
  loan: { status: LoanStatus; endDate: string },
  today: string,
) {
  return loan.status === "approved" && loan.endDate < today;
}

/**
 * One loan, as shown in My requests, Incoming and the admin list. The people
 * line is passed in as text because each view names a different party, and
 * always by display name only.
 */
export function LoanCard({
  toolName,
  people,
  startDate,
  endDate,
  status,
  overdue = false,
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
  overdue?: boolean;
  note?: string;
  error?: string | null;
  /** Action buttons. */
  children?: ReactNode;
}) {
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
          {overdue && <Badge tone="red">Overdue</Badge>}
          <Badge tone={tone}>{label}</Badge>
        </div>
      </div>
      {note && <p className={mutedClass}>{note}</p>}
      <InlineError message={error} />
      {children && (
        <div className="flex flex-wrap justify-end gap-3">{children}</div>
      )}
    </li>
  );
}
