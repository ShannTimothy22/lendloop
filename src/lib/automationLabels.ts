// Wording for the automation activity shown on a loan ("Reminder sent 2 days
// ago"). Pure functions: the server decides WHAT each viewer may see
// (convex/views.ts); this only turns what arrived into a sentence.

import { daysInRange, toDay } from "./days";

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
    return { text: `${subject} sent${recipient} ${when}`, tone: "muted" };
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

/**
 * One row of the admin's "what went wrong" list. A failed n8n run carries a
 * `detail` (workflow, node, execution id); a loan event says which tool.
 */
export function describeProblem(
  problem: ActivityItem & { detail?: string; toolName: string | null },
  today: string,
): string {
  const when = whenLabel(problem.at, today);
  if (problem.type === "workflow_error") {
    return `n8n run failed ${when}: ${problem.detail ?? "no details"}`;
  }
  const line = describeActivity(problem, { viewer: "admin", today }).text;
  return problem.toolName ? `${line} · ${problem.toolName}` : line;
}
