import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  describeActivity,
  describeProblem,
  problemBadge,
  reasonLabel,
  splitProblems,
  whenLabel,
  type ActivityItem,
  type ProblemItem,
} from "./automationLabels";

const TODAY = "2026-06-22";
/** Noon, local time, `daysAgo` days before TODAY. */
const at = (daysAgo: number) => new Date(2026, 5, 22 - daysAgo, 12).getTime();

const item = (
  type: ActivityItem["type"],
  status: ActivityItem["status"],
  daysAgo = 0,
  reason?: string,
): ActivityItem => ({ type, status, at: at(daysAgo), ...(reason ? { reason } : {}) });

describe("whenLabel", () => {
  test("today, yesterday, then a number of days", () => {
    expect(whenLabel(at(0), TODAY)).toBe("today");
    expect(whenLabel(at(1), TODAY)).toBe("yesterday");
    expect(whenLabel(at(2), TODAY)).toBe("2 days ago");
    expect(whenLabel(at(40), TODAY)).toBe("40 days ago");
  });

  test("a time slightly ahead of the viewer's clock is still today", () => {
    expect(whenLabel(at(-1), TODAY)).toBe("today");
  });
});

describe("describeActivity", () => {
  test("a reminder that went out, as each viewer reads it", () => {
    const reminder = item("overdue_reminder", "sent", 2);

    expect(
      describeActivity(reminder, { viewer: "borrower", today: TODAY }),
    ).toEqual({ text: "Overdue reminder sent to you 2 days ago", tone: "muted" });
    expect(
      describeActivity(reminder, { viewer: "owner", today: TODAY, otherName: "Bob" }).text,
    ).toBe("Overdue reminder sent to Bob 2 days ago");
    expect(describeActivity(reminder, { viewer: "admin", today: TODAY }).text).toBe(
      "Overdue reminder sent 2 days ago",
    );
  });

  test("a notification skipped for want of a verified email is a warning", () => {
    expect(
      describeActivity(item("request_approved", "skipped", 0, "NO_VERIFIED_EMAIL"), {
        viewer: "borrower",
        today: TODAY,
      }),
    ).toEqual({
      text: "Approval email to you skipped today: no verified email on file",
      tone: "warn",
    });
  });

  test("the owner is told a reminder did not go out, without a reason", () => {
    expect(
      describeActivity(item("overdue_reminder", "skipped", 1), {
        viewer: "owner",
        today: TODAY,
        otherName: "Nora",
      }),
    ).toEqual({
      text: "Overdue reminder to Nora skipped yesterday",
      tone: "warn",
    });
  });

  test("a failure reads as 'could not be sent', with the reason when there is one", () => {
    expect(
      describeActivity(item("request_created", "failed"), { viewer: "owner", today: TODAY })
        .text,
    ).toBe("New-request email to you could not be sent today");
    expect(
      describeActivity(item("request_created", "failed", 0, "HTTP_503"), {
        viewer: "admin",
        today: TODAY,
      }).text,
    ).toBe("New-request email could not be sent today: n8n answered with HTTP 503");
  });

  test("a message that failed first and then went out says so, in each viewer's words", () => {
    const approval = { ...item("request_approved", "sent"), deliveredOnRetry: true };
    const reminder = { ...item("overdue_reminder", "sent", 1), deliveredOnRetry: true };

    expect(describeActivity(approval, { viewer: "borrower", today: TODAY })).toEqual({
      text: "Approval email delivered to you on retry today",
      tone: "muted",
    });
    expect(
      describeActivity(reminder, { viewer: "owner", today: TODAY, otherName: "Bob" }).text,
    ).toBe("Overdue reminder delivered to Bob on retry yesterday");
    expect(describeActivity(approval, { viewer: "admin", today: TODAY }).text).toBe(
      "Approval email delivered on retry today",
    );
  });

  test("the mark only changes a line that says sent", () => {
    // The server never sends this combination; if it did, the failure wins.
    const odd = { ...item("request_approved", "failed"), deliveredOnRetry: true };

    expect(describeActivity(odd, { viewer: "admin", today: TODAY }).text).toBe(
      "Approval email could not be sent today",
    );
  });

  test.each([
    ["request_created", "New-request email"],
    ["request_approved", "Approval email"],
    ["request_declined", "Decline email"],
    ["request_cancelled", "Cancellation email"],
    ["loan_returned", "Return confirmation email"],
  ] as const)("%s is called the %s", (type, subject) => {
    expect(
      describeActivity(item(type, "sent"), { viewer: "admin", today: TODAY }).text,
    ).toBe(`${subject} sent today`);
  });
});

describe("reasonLabel", () => {
  test("known codes become words, HTTP codes keep their number, unknown ones are shown as is", () => {
    expect(reasonLabel("NOT_CONFIGURED")).toBe("notifications are not set up");
    expect(reasonLabel("EMAIL_SEND_FAILED")).toBe("the email could not be sent");
    expect(reasonLabel("HTTP_401")).toBe("n8n answered with HTTP 401");
    expect(reasonLabel("SOMETHING_NEW")).toBe("SOMETHING_NEW");
  });
});

describe("the admin's problem list", () => {
  // Dates are printed without the year when it is the current one.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 5, 22, 12));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const DRILL = {
    toolName: "Drill",
    dates: { startDate: "2026-06-16", endDate: "2026-06-17" },
  };
  const NO_LOAN = { toolName: null, dates: null };
  const RUN = "LendLoop 1: Request notification · Email could not be sent · execution 41";

  const problem = (
    type: ActivityItem["type"],
    status: ActivityItem["status"],
    state: ProblemItem["state"],
    extra: Partial<ProblemItem> = {},
  ): ProblemItem => ({
    ...item(type, status, 0, extra.reason),
    ...NO_LOAN,
    state,
    ...extra,
  });

  describe("describeProblem", () => {
    test("a failed n8n run says where to look", () => {
      expect(
        describeProblem(
          {
            ...problem("workflow_error", "failed", "needs_attention", {
              reason: "WORKFLOW_ERROR",
              detail: "LendLoop 2: Overdue reminders · Fetch overdue loans · execution 50",
            }),
            at: at(1),
          },
          TODAY,
        ),
      ).toBe(
        "n8n run failed yesterday: LendLoop 2: Overdue reminders · Fetch overdue loans · execution 50",
      );
    });

    test("a failed run that belongs to a loan names it: the tool and the dates", () => {
      expect(
        describeProblem(
          problem("workflow_error", "failed", "needs_attention", { detail: RUN, ...DRILL }),
          TODAY,
        ),
      ).toBe(`n8n run failed today: ${RUN} · Drill, Jun 16 – Jun 17`);
    });

    test("a loan event names its loan the same way", () => {
      expect(
        describeProblem(
          problem("overdue_reminder", "failed", "needs_attention", {
            reason: "EMAIL_SEND_FAILED",
            ...DRILL,
          }),
          TODAY,
        ),
      ).toBe(
        "Overdue reminder could not be sent today: the email could not be sent · Drill, Jun 16 – Jun 17",
      );
      expect(
        describeProblem(
          problem("request_created", "skipped", "needs_attention", { reason: "NOT_CONFIGURED" }),
          TODAY,
        ),
      ).toBe("New-request email skipped today: notifications are not set up");
    });

    test("a loan whose listing was removed is still identified by its dates", () => {
      expect(
        describeProblem(
          problem("request_cancelled", "failed", "needs_attention", {
            reason: "HTTP_500",
            toolName: null,
            dates: { startDate: "2026-06-16", endDate: "2026-06-16" },
          }),
          TODAY,
        ),
      ).toBe(
        "Cancellation email could not be sent today: n8n answered with HTTP 500 · a removed listing, Jun 16",
      );
    });

    test("a message delivered on a retry reads as delivered, not as sent or failed", () => {
      expect(
        describeProblem(
          problem("request_approved", "sent", "delivered_on_retry", DRILL),
          TODAY,
        ),
      ).toBe("Approval email delivered on retry today · Drill, Jun 16 – Jun 17");
    });

    test("a failed run whose email got through afterwards says both", () => {
      expect(
        describeProblem(
          problem("workflow_error", "failed", "delivered_on_retry", { detail: RUN, ...DRILL }),
          TODAY,
        ),
      ).toBe(
        `n8n run failed today, the email was delivered on a retry: ${RUN} · Drill, Jun 16 – Jun 17`,
      );
    });
  });

  describe("problemBadge", () => {
    test("one badge per state", () => {
      expect(problemBadge(problem("request_approved", "failed", "needs_attention"))).toEqual({
        label: "Failed",
        tone: "red",
      });
      expect(problemBadge(problem("workflow_error", "failed", "needs_attention"))).toEqual({
        label: "Failed",
        tone: "red",
      });
      expect(problemBadge(problem("loan_returned", "skipped", "needs_attention"))).toEqual({
        label: "Skipped",
        tone: "amber",
      });
      expect(problemBadge(problem("request_declined", "skipped", "nothing_to_do"))).toEqual({
        label: "Skipped",
        tone: "gray",
      });
    });

    test("anything delivered on a retry says so, including the failed run behind it", () => {
      const delivered = { label: "Delivered on retry", tone: "green" };

      expect(problemBadge(problem("request_approved", "sent", "delivered_on_retry"))).toEqual(
        delivered,
      );
      expect(problemBadge(problem("workflow_error", "failed", "delivered_on_retry"))).toEqual(
        delivered,
      );
    });
  });

  describe("splitProblems", () => {
    test("needs attention on one side, everything else is history, order kept", () => {
      const rows = [
        problem("workflow_error", "failed", "needs_attention", { detail: "a" }),
        problem("loan_returned", "skipped", "needs_attention"),
        problem("request_declined", "skipped", "nothing_to_do"),
        problem("request_approved", "sent", "delivered_on_retry"),
      ];

      const { attention, history } = splitProblems(rows);

      expect(attention).toEqual([rows[0], rows[1]]);
      expect(history).toEqual([rows[2], rows[3]]);
    });

    test("nothing open: the attention side is empty, which is the 'all clear'", () => {
      const rows = [problem("request_approved", "sent", "delivered_on_retry")];

      expect(splitProblems(rows).attention).toEqual([]);
      expect(splitProblems([])).toEqual({ attention: [], history: [] });
    });
  });
});
