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
// The admin's problem list
// ---------------------------------------------------------------------------

/**
 * One row of the admin's list, as automationEvents.recentProblems returns
 * it. `state` is decided on the server (see there for what each means);
 * nothing here re-derives it.
 */
export type ProblemItem = ActivityItem & {
  state: "needs_attention" | "delivered_on_retry" | "nothing_to_do";
  /** Only on a failed n8n run: workflow, node and execution id. */
  detail?: string;
  /** Both null when the event is about no loan. */
  toolName: string | null;
  dates: { startDate: string; endDate: string } | null;
};

/** "Drill, Jun 16 – Jun 17": which loan a row is about, or null for none. */
function loanLabel(problem: ProblemItem): string | null {
  if (problem.dates === null) {
    return problem.toolName;
  }
  const { startDate, endDate } = problem.dates;
  return `${problem.toolName ?? "a removed listing"}, ${formatRange(startDate, endDate)}`;
}

/**
 * One row as a sentence. A failed n8n run carries a `detail` (where to look
 * in n8n); every row that belongs to a loan ends with which one.
 */
export function describeProblem(problem: ProblemItem, today: string): string {
  const delivered = problem.state === "delivered_on_retry";
  const line =
    problem.type === "workflow_error"
      ? `n8n run failed ${whenLabel(problem.at, today)}${
          delivered ? ", the email was delivered on a retry" : ""
        }: ${problem.detail ?? "no details"}`
      : describeActivity(
          { ...problem, deliveredOnRetry: delivered },
          { viewer: "admin", today },
        ).text;
  const loan = loanLabel(problem);
  return loan === null ? line : `${line} · ${loan}`;
}

/** The badge beside a row: its outcome in a word or two. */
export function problemBadge(problem: ProblemItem): {
  label: string;
  tone: "red" | "amber" | "green" | "gray";
} {
  if (problem.state === "delivered_on_retry") {
    return { label: "Delivered on retry", tone: "green" };
  }
  if (problem.status === "skipped") {
    return {
      label: "Skipped",
      tone: problem.state === "needs_attention" ? "amber" : "gray",
    };
  }
  return { label: "Failed", tone: "red" };
}

/**
 * The two halves of the list: what is still wrong, and what is only kept as
 * a record. The server already sends them in this order.
 */
export function splitProblems<Problem extends Pick<ProblemItem, "state">>(
  problems: Problem[],
): { attention: Problem[]; history: Problem[] } {
  return {
    attention: problems.filter((problem) => problem.state === "needs_attention"),
    history: problems.filter((problem) => problem.state !== "needs_attention"),
  };
}
