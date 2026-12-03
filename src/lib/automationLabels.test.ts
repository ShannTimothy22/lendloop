import { describe, expect, test } from "vitest";
import {
  describeActivity,
  describeProblem,
  reasonLabel,
  whenLabel,
  type ActivityItem,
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

describe("describeProblem", () => {
  test("a failed n8n run says where to look", () => {
    expect(
      describeProblem(
        {
          ...item("workflow_error", "failed", 1, "WORKFLOW_ERROR"),
          detail: "LendLoop 1: Request notification · Send email · execution 41",
          toolName: null,
        },
        TODAY,
      ),
    ).toBe(
      "n8n run failed yesterday: LendLoop 1: Request notification · Send email · execution 41",
    );
  });

  test("a loan event names the tool", () => {
    expect(
      describeProblem(
        { ...item("overdue_reminder", "failed", 0, "EMAIL_SEND_FAILED"), toolName: "Drill" },
        TODAY,
      ),
    ).toBe("Overdue reminder could not be sent today: the email could not be sent · Drill");
    expect(
      describeProblem(
        { ...item("request_created", "skipped", 0, "NOT_CONFIGURED"), toolName: null },
        TODAY,
      ),
    ).toBe("New-request email skipped today: notifications are not set up");
  });
});
