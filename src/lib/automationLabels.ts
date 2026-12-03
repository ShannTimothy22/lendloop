// Wording for the automation activity shown on a loan ("Reminder sent 2 days
// ago"). Pure functions: the server decides WHAT each viewer may see
// (convex/views.ts); this only turns what arrived into a sentence.

import { daysInRange, formatRange, toDay } from "./days";

export type ActivityType =
  | "request_created"
  | "request_approved"
  | "request_declined"
  | "request_cancelled"
  | "loan_returned"
  | "overdue_reminder"
  | "workflow_error";

export type ActivityItem = {
  type: ActivityType;
  status: "sent" | "failed" | "skipped";
  reason?: string;
  /** The message failed first and went out on a later attempt. */
  deliveredOnRetry?: boolean;
  /** Server timestamp in milliseconds. */
  at: number;
};

/** Who is reading the line; it changes "to you" / "to Bob" / neither. */
export type ActivityViewer = "borrower" | "owner" | "admin";

export type ActivityLine = { text: string; tone: "muted" | "warn" };

const SUBJECT: Record<ActivityType, string> = {
  request_created: "New-request email",
  request_approved: "Approval email",
  request_declined: "Decline email",
  request_cancelled: "Cancellation email",
  loan_returned: "Return confirmation email",
  overdue_reminder: "Overdue reminder",
  workflow_error: "Automation run",
};

const REASON: Record<string, string> = {
  NO_VERIFIED_EMAIL: "no verified email on file",
  NOT_CONFIGURED: "notifications are not set up",
  INVALID_CONFIG: "the notification settings are not valid",
  EMAIL_SEND_FAILED: "the email could not be sent",
  NETWORK_ERROR: "n8n could not be reached",
  WORKFLOW_ERROR: "an n8n run failed",
  INTERNAL_ERROR: "an internal error",
  LOAN_NOT_FOUND: "the loan no longer exists",
  RECIPIENT_NOT_FOUND: "the recipient no longer exists",
};

/** A reason code as words. Unknown codes are shown as they are. */
export function reasonLabel(reason: string): string {
  const http = /^HTTP_(\d{3})$/.exec(reason);
  if (http) {
    return `n8n answered with HTTP ${http[1]}`;
  }
  return REASON[reason] ?? reason;
}

/** "today", "yesterday" or "3 days ago", by the viewer's own calendar. */
export function whenLabel(at: number, today: string): string {
  const day = toDay(new Date(at));
  const daysAgo = day >= today ? 0 : daysInRange(day, today) - 1;
  if (daysAgo === 0) return "today";
  if (daysAgo === 1) return "yesterday";
  return `${daysAgo} days ago`;
}

/**
 * One activity item as a line of text.
 *
 * `otherName` is the other party's display name: the borrower's when the
 * owner is looking. It is only used for overdue reminders, which are the one
 * kind of event the owner sees that was sent to someone else.
 */
export function describeActivity(
  item: ActivityItem,
  context: { viewer: ActivityViewer; today: string; otherName?: string },
): ActivityLine {
  const when = whenLabel(item.at, context.today);
  const subject = SUBJECT[item.type];
  const reason = item.reason ? `: ${reasonLabel(item.reason)}` : "";

  // A reminder the owner is told about went to the borrower, not to them.
  const toSomeoneElse =
    context.viewer === "owner" && item.type === "overdue_reminder";
  const recipient =
    context.viewer === "admin"
      ? ""
      : toSomeoneElse
        ? ` to ${context.otherName ?? "the borrower"}`
        : " to you";

  if (item.status === "sent") {
    return {
      text: item.deliveredOnRetry
        ? `${subject} delivered${recipient} on retry ${when}`
        : `${subject} sent${recipient} ${when}`,
      tone: "muted",
    };
  }
  if (item.status === "skipped") {
    return {
      text: `${subject}${recipient} skipped ${when}${reason}`,
      tone: "warn",
    };
  }
  return {
    text: `${subject}${recipient} could not be sent ${when}${reason}`,
    tone: "warn",
  };
}

export function describeAll(
  items: ActivityItem[],
  context: { viewer: ActivityViewer; today: string; otherName?: string },
): ActivityLine[] {
  return items.map((item) => describeActivity(item, context));
}

// ---------------------------------------------------------------------------
// The admin's automation list
// ---------------------------------------------------------------------------

/**
 * One row of the admin's list, as automationEvents.recentEvents returns it.
 * `state` is decided on the server (see there for what each means); nothing
 * here re-derives it.
 */
export type AutomationRow = ActivityItem & {
  state: "sent" | "needs_attention" | "delivered_on_retry" | "nothing_to_do";
  /** Only on a failed n8n run: workflow, node and execution id. */
  detail?: string;
  /** Both null when the event is about no loan. */
  toolName: string | null;
  dates: { startDate: string; endDate: string } | null;
};

/** "Drill, Jun 16 – Jun 17": which loan a row is about, or null for none. */
function loanLabel(row: AutomationRow): string | null {
  if (row.dates === null) {
    return row.toolName;
  }
  const { startDate, endDate } = row.dates;
  return `${row.toolName ?? "a removed listing"}, ${formatRange(startDate, endDate)}`;
}

/**
 * One row as a sentence. A failed n8n run carries a `detail` (where to look
 * in n8n); every row that belongs to a loan ends with which one.
 */
export function describeRow(row: AutomationRow, today: string): string {
  const delivered = row.state === "delivered_on_retry";
  const line =
    row.type === "workflow_error"
      ? `n8n run failed ${whenLabel(row.at, today)}${
          delivered ? ", the email was delivered on a retry" : ""
        }: ${row.detail ?? "no details"}`
      : describeActivity(
          { ...row, deliveredOnRetry: delivered },
          { viewer: "admin", today },
        ).text;
  const loan = loanLabel(row);
  return loan === null ? line : `${line} · ${loan}`;
}

/**
 * Which filter a row falls under. The four kinds are the four badges:
 * a failed run whose email got through later is "delivered on retry", not
 * "failed", exactly as its badge says.
 */
export type RowCategory = "failed" | "sent" | "retried" | "skipped";

export function rowCategory(row: Pick<AutomationRow, "state" | "status">): RowCategory {
  if (row.state === "delivered_on_retry") return "retried";
  if (row.state === "sent") return "sent";
  return row.status === "skipped" ? "skipped" : "failed";
}

/** The badge beside a row: its outcome in a word or two. */
export function rowBadge(row: Pick<AutomationRow, "state" | "status">): {
  label: string;
  tone: "red" | "amber" | "green" | "gray";
} {
  switch (rowCategory(row)) {
    case "retried":
      return { label: "Delivered on retry", tone: "green" };
    case "sent":
      return { label: "Sent", tone: "green" };
    case "skipped":
      // Amber when it is the operator's to fix (notifications not set up).
      return {
        label: "Skipped",
        tone: row.state === "needs_attention" ? "amber" : "gray",
      };
    case "failed":
      return { label: "Failed", tone: "red" };
  }
}

/** What is still wrong: the rows of the "Needs attention" list, order kept. */
export function needsAttention<Row extends Pick<AutomationRow, "state">>(
  rows: Row[],
): Row[] {
  return rows.filter((row) => row.state === "needs_attention");
}

export type AutomationFilter = "all" | RowCategory;

/** The filter buttons above the log. Each label is the badge of its rows. */
export const AUTOMATION_FILTERS: readonly { id: AutomationFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "failed", label: "Failed" },
  { id: "sent", label: "Sent" },
  { id: "retried", label: "Delivered on retry" },
  { id: "skipped", label: "Skipped" },
];

export function filterRows<Row extends Pick<AutomationRow, "state" | "status">>(
  rows: Row[],
  filter: AutomationFilter,
): Row[] {
  return filter === "all" ? rows : rows.filter((row) => rowCategory(row) === filter);
}

/** How many rows each filter would show, for the numbers on the buttons. */
export function countByFilter(
  rows: Pick<AutomationRow, "state" | "status">[],
): Record<AutomationFilter, number> {
  const counts = { all: rows.length, failed: 0, sent: 0, retried: 0, skipped: 0 };
  for (const row of rows) {
    counts[rowCategory(row)] += 1;
  }
  return counts;
}

/** The log in time order, newest first. Returns a new list. */
export function newestFirst<Row extends Pick<AutomationRow, "at">>(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => b.at - a.at);
}
