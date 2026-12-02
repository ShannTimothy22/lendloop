// Calendar-day helpers for loan dates. Pure functions with no Convex imports.
//
// Loan dates are "YYYY-MM-DD" strings (see convex/schema.ts). In that format
// plain string comparison is also chronological comparison, so `a <= b` on two
// valid days is correct. Everything here first makes sure a string really is a
// valid day, because the argument validator only guarantees "some string".

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Days since 1970-01-01 for a real calendar day, or null for anything else:
 * wrong shape ("2026-6-1", "tomorrow"), or a day that does not exist
 * ("2026-02-31"), which JavaScript would otherwise silently roll into March.
 */
export function dayNumber(day: string): number | null {
  if (!DAY_PATTERN.test(day)) {
    return null;
  }
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, dayOfMonth));
  const roundTrips =
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === dayOfMonth;
  return roundTrips ? date.getTime() / MS_PER_DAY : null;
}

/** The UTC calendar day of a timestamp, as "YYYY-MM-DD". */
export function dayOfTimestamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The earliest day that is still "today" somewhere on Earth.
 *
 * The server does not know the caller's time zone, and a zone sent by the
 * client could simply be made up. So "not in the past" is judged against the
 * latest time zone (UTC-12): a start date is rejected only when it is already
 * over everywhere. The cost is that someone far east of UTC can pick what is,
 * for them, yesterday; that is harmless, and it never rejects an honest
 * "today".
 */
export function earliestToday(nowMs: number): string {
  return dayOfTimestamp(nowMs - 12 * 60 * 60 * 1000);
}

/**
 * The latest day that is already "today" somewhere on Earth: the mirror image
 * of earliestToday, judged against the earliest time zone (UTC+14).
 *
 * Used for "has this day begun yet?". A day counts as not begun only when it
 * has not started anywhere, so someone far east of UTC is never told that
 * their today has not arrived.
 */
export function latestToday(nowMs: number): string {
  return dayOfTimestamp(nowMs + 14 * 60 * 60 * 1000);
}

/**
 * Has this day begun anywhere on Earth yet? This is THE definition of "the
 * loan has started" (called with its start date). Two rules hang on it and
 * must never disagree, so both call this one function: a loan can be marked
 * returned only once it has started, and an approved loan can be cancelled
 * only until then.
 *
 * Accepted trade-off: "anywhere on Earth" means UTC+14, so for most people a
 * loan counts as started some hours before their own midnight (from 10:00 UTC
 * the day before; 18:00 in UTC+8). In that stretch a booking can no longer be
 * cancelled in the app, which errs on the side of the tool already having
 * changed hands.
 *
 * Production note: a real deployment serves one neighborhood, so it would
 * store a single community time zone and judge "today", "started" and
 * "overdue" in that zone. earliestToday and latestToday then collapse into
 * one date and this gap disappears. It is a server setting, never something
 * the client sends.
 */
export function dayHasBegun(day: string, nowMs: number): boolean {
  return day <= latestToday(nowMs);
}

type DayRange = { startDate: string; endDate: string };

/** Both ranges are inclusive, so sharing a single day counts as overlapping. */
export function rangesOverlap(a: DayRange, b: DayRange): boolean {
  return a.startDate <= b.endDate && b.startDate <= a.endDate;
}
