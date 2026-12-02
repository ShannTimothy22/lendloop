import { describe, expect, test } from "vitest";
import {
  byUrgency,
  canCancelBooking,
  isOverdue,
  loanPhase,
  type DatedLoan,
} from "./loanPhase";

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

describe("canCancelBooking", () => {
  // The date the server goes by: the furthest-ahead time zone's today.
  const LATEST = "2026-06-16";

  test("an approved loan can be cancelled while its start date has not begun anywhere", () => {
    expect(
      canCancelBooking(loan("approved", "2026-06-17", "2026-06-18"), LATEST),
    ).toBe(true);
  });

  test("not once the start date has begun somewhere, even if it is still upcoming for the viewer", () => {
    const startsTomorrowHere = loan("approved", "2026-06-16", "2026-06-18");
    expect(loanPhase(startsTomorrowHere, TODAY)).toBe("upcoming");
    expect(canCancelBooking(startsTomorrowHere, LATEST)).toBe(false);
  });

  test("not while the date is unknown (prerender)", () => {
    expect(
      canCancelBooking(loan("approved", "2026-06-17", "2026-06-18"), null),
    ).toBe(false);
  });

  test.each(["requested", "declined", "cancelled", "returned"] as const)(
    "a %s loan is not a booking",
    (status) => {
      expect(
        canCancelBooking(loan(status, "2026-06-20", "2026-06-22"), LATEST),
      ).toBe(false);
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
