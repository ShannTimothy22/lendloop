import { describe, expect, test } from "vitest";
import { byUrgency, isOverdue, loanPhase, type DatedLoan } from "./loanPhase";

const TODAY = "2026-06-15";

const loan = (
  status: DatedLoan["status"],
  startDate: string,
  endDate: string,
) => ({ status, startDate, endDate });

describe("loanPhase", () => {
  test("a request is waiting, whatever its dates", () => {
    expect(loanPhase(loan("requested", "2026-06-20", "2026-06-22"), TODAY)).toBe(
      "waiting",
    );
  });

  test("an approved loan is upcoming until its start date, then active", () => {
    expect(loanPhase(loan("approved", "2026-06-16", "2026-06-18"), TODAY)).toBe(
      "upcoming",
    );
    // Starting today counts as active.
    expect(loanPhase(loan("approved", "2026-06-15", "2026-06-18"), TODAY)).toBe(
      "active",
    );
    expect(loanPhase(loan("approved", "2026-06-10", "2026-06-18"), TODAY)).toBe(
      "active",
    );
  });

  test("an overdue loan is still active, and flagged", () => {
    const late = loan("approved", "2026-06-08", "2026-06-10");
    expect(loanPhase(late, TODAY)).toBe("active");
    expect(isOverdue(late, TODAY)).toBe(true);
    // Due today is not overdue yet.
    expect(isOverdue(loan("approved", "2026-06-10", "2026-06-15"), TODAY)).toBe(
      false,
    );
  });

  test.each(["declined", "cancelled", "returned"] as const)(
    "%s is closed and never overdue",
    (status) => {
      const closed = loan(status, "2026-06-08", "2026-06-10");
      expect(loanPhase(closed, TODAY)).toBe("closed");
      expect(isOverdue(closed, TODAY)).toBe(false);
    },
  );
});

describe("byUrgency", () => {
  test("waiting, then active, then upcoming, then closed; order kept within a group", () => {
    const loans = [
      { id: "returned", ...loan("returned", "2026-06-01", "2026-06-02") },
      { id: "upcoming", ...loan("approved", "2026-06-20", "2026-06-22") },
      { id: "waiting-1", ...loan("requested", "2026-06-25", "2026-06-26") },
      { id: "active", ...loan("approved", "2026-06-14", "2026-06-18") },
      { id: "declined", ...loan("declined", "2026-06-20", "2026-06-22") },
      { id: "waiting-2", ...loan("requested", "2026-06-17", "2026-06-17") },
      { id: "overdue", ...loan("approved", "2026-06-08", "2026-06-10") },
    ];

    expect(byUrgency(loans, TODAY).map((entry) => entry.id)).toEqual([
      "waiting-1",
      "waiting-2",
      "active",
      "overdue",
      "upcoming",
      "returned",
      "declined",
    ]);
    // The input is not mutated.
    expect(loans[0].id).toBe("returned");
  });
});
