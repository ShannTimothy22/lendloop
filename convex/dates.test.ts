import { describe, expect, test } from "vitest";
import {
  dayHasBegun,
  dayNumber,
  dayOfTimestamp,
  earliestToday,
  latestToday,
  rangesOverlap,
} from "./dates";

describe("dayNumber", () => {
  test("accepts real calendar days", () => {
    expect(dayNumber("1970-01-01")).toBe(0);
    expect(dayNumber("1970-01-02")).toBe(1);
    expect(dayNumber("2028-02-29")).not.toBeNull(); // leap year
  });

  test.each([
    "2026-6-1", // not zero-padded
    "2026/06/01",
    "06-01-2026",
    "2026-06-01T00:00:00Z",
    " 2026-06-01",
    "tomorrow",
    "",
    "2026-02-31", // would roll over into March
    "2027-02-29", // not a leap year
    "2026-13-01",
    "2026-00-10",
    "2026-06-00",
  ])("rejects %j", (value) => {
    expect(dayNumber(value)).toBeNull();
  });
});

describe("earliestToday", () => {
  test("is the day in the latest time zone (UTC-12)", () => {
    // 2026-06-15 08:00 UTC is still 2026-06-14 in UTC-12.
    expect(earliestToday(Date.UTC(2026, 5, 15, 8))).toBe("2026-06-14");
    // By 12:00 UTC the 14th is over everywhere.
    expect(earliestToday(Date.UTC(2026, 5, 15, 12))).toBe("2026-06-15");
    expect(dayOfTimestamp(Date.UTC(2026, 5, 15, 8))).toBe("2026-06-15");
  });
});

describe("latestToday and dayHasBegun", () => {
  test("latestToday is the day in the earliest time zone (UTC+14)", () => {
    // 2026-06-19 09:59 UTC is still the 19th even in UTC+14.
    expect(latestToday(Date.UTC(2026, 5, 19, 9, 59))).toBe("2026-06-19");
    // At 10:00 UTC the 20th begins there.
    expect(latestToday(Date.UTC(2026, 5, 19, 10))).toBe("2026-06-20");
  });

  test("a day has begun once it has started in any time zone, and stays begun", () => {
    expect(dayHasBegun("2026-06-20", Date.UTC(2026, 5, 19, 9, 59))).toBe(false);
    expect(dayHasBegun("2026-06-20", Date.UTC(2026, 5, 19, 10))).toBe(true);
    expect(dayHasBegun("2026-06-20", Date.UTC(2026, 5, 25, 12))).toBe(true);
  });
});

describe("rangesOverlap", () => {
  const range = (startDate: string, endDate: string) => ({ startDate, endDate });

  test("inclusive on both ends", () => {
    const june10to12 = range("2026-06-10", "2026-06-12");
    expect(rangesOverlap(june10to12, range("2026-06-12", "2026-06-14"))).toBe(true);
    expect(rangesOverlap(june10to12, range("2026-06-08", "2026-06-10"))).toBe(true);
    expect(rangesOverlap(june10to12, range("2026-06-11", "2026-06-11"))).toBe(true);
    expect(rangesOverlap(june10to12, range("2026-06-01", "2026-06-30"))).toBe(true);
    expect(rangesOverlap(june10to12, range("2026-06-13", "2026-06-14"))).toBe(false);
    expect(rangesOverlap(june10to12, range("2026-06-01", "2026-06-09"))).toBe(false);
  });
});
