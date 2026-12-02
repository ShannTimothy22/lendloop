// Calendar-day helpers for the browser. Days are "YYYY-MM-DD" strings, the
// same format the server stores, so they compare correctly as plain text.
// The server's rules (convex/dates.ts, convex/loans.ts) are the authority;
// these only drive what the date picker lets you click.

const pad = (n: number) => String(n).padStart(2, "0");

export function toDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function fromDay(day: string): Date {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  return new Date(year, month - 1, dayOfMonth);
}

/** Today in the viewer's own time zone. */
export function localToday(): string {
  return toDay(new Date());
}

export function addDays(day: string, amount: number): string {
  const date = fromDay(day);
  date.setDate(date.getDate() + amount);
  return toDay(date);
}

/** Number of days in an inclusive range. */
export function daysInRange(startDate: string, endDate: string): number {
  const ms = fromDay(endDate).getTime() - fromDay(startDate).getTime();
  return Math.round(ms / 86_400_000) + 1;
}

/** "Jun 20", or "Jun 20, 2027" when it is not this year. */
export function formatDay(day: string): string {
  const date = fromDay(day);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
}

export function formatRange(startDate: string, endDate: string): string {
  return startDate === endDate
    ? formatDay(startDate)
    : `${formatDay(startDate)} – ${formatDay(endDate)}`;
}

export function formatMonth(year: number, monthIndex: number): string {
  return new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
  }).format(new Date(year, monthIndex, 1));
}

/**
 * The days of a month laid out for a Monday-first, 7-column grid. Leading
 * nulls are the empty cells before the 1st.
 */
export function monthGrid(year: number, monthIndex: number): (string | null)[] {
  const first = new Date(year, monthIndex, 1);
  const leading = (first.getDay() + 6) % 7;
  const count = new Date(year, monthIndex + 1, 0).getDate();
  const cells: (string | null)[] = Array.from({ length: leading }, () => null);
  for (let dayOfMonth = 1; dayOfMonth <= count; dayOfMonth++) {
    cells.push(toDay(new Date(year, monthIndex, dayOfMonth)));
  }
  return cells;
}
