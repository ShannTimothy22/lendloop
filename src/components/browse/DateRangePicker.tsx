"use client";

import { useState } from "react";
import {
  addDays,
  daysInRange,
  formatDay,
  formatMonth,
  formatRange,
  monthGrid,
} from "@/lib/days";

export type DayRange = { startDate: string; endDate: string };
export type Selection = { start: string | null; end: string | null };

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

/**
 * A small calendar for picking an inclusive date range.
 *
 * Days that cannot be requested are disabled: days before today, days inside
 * an already approved loan, and, once a start day is picked, anything that
 * would make the range cross a booked day or exceed the maximum length.
 *
 * This only prevents picking a range that is certain to be refused. It is not
 * what enforces the rules: the same checks run in loans.request on the
 * server, which is also the only place that sees bookings made by someone
 * else a moment ago.
 */
export function DateRangePicker({
  today,
  bookedRanges,
  maxDays,
  value,
  onChange,
}: {
  today: string;
  bookedRanges: DayRange[];
  maxDays: number;
  value: Selection;
  onChange: (next: Selection) => void;
}) {
  const [view, setView] = useState(() => {
    const [year, month] = today.split("-").map(Number);
    return { year, monthIndex: month - 1 };
  });

  const isBooked = (day: string) =>
    bookedRanges.some((r) => r.startDate <= day && day <= r.endDate);

  // With a start picked and no end yet, the end may go no further than the
  // length limit or the day before the next booking, whichever comes first.
  const picking = value.start !== null && value.end === null;
  let lastEnd: string | null = null;
  if (value.start !== null) {
    lastEnd = addDays(value.start, maxDays - 1);
    for (const range of bookedRanges) {
      if (range.startDate > value.start && range.startDate <= lastEnd) {
        lastEnd = addDays(range.startDate, -1);
      }
    }
  }

  function isDisabled(day: string) {
    if (day < today || isBooked(day)) return true;
    return picking && lastEnd !== null && day > lastEnd;
  }

  function pick(day: string) {
    if (picking && value.start !== null && day >= value.start) {
      onChange({ start: value.start, end: day });
    } else {
      // First click, a click before the start, or starting over.
      onChange({ start: day, end: null });
    }
  }

  const todayMonth = today.slice(0, 7);
  const viewMonth = `${view.year}-${String(view.monthIndex + 1).padStart(2, "0")}`;
  const step = (delta: number) =>
    setView(({ year, monthIndex }) => {
      const next = new Date(year, monthIndex + delta, 1);
      return { year: next.getFullYear(), monthIndex: next.getMonth() };
    });

  const navButton =
    "flex size-10 items-center justify-center rounded-md text-lg hover:bg-zinc-100 disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-zinc-800";

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          className={navButton}
          onClick={() => step(-1)}
          disabled={viewMonth <= todayMonth}
          aria-label="Previous month"
        >
          ‹
        </button>
        <p className="text-sm font-medium" aria-live="polite">
          {formatMonth(view.year, view.monthIndex)}
        </p>
        <button
          type="button"
          className={navButton}
          onClick={() => step(1)}
          aria-label="Next month"
        >
          ›
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEKDAYS.map((weekday) => (
          <span key={weekday} className="py-1 text-xs text-zinc-500">
            {weekday}
          </span>
        ))}
        {monthGrid(view.year, view.monthIndex).map((day, index) => {
          if (day === null) {
            return <span key={`blank-${index}`} />;
          }
          const booked = isBooked(day);
          const disabled = isDisabled(day);
          const isEdge = day === value.start || day === value.end;
          const inRange =
            value.start !== null &&
            value.end !== null &&
            day > value.start &&
            day < value.end;
          let look =
            "hover:bg-emerald-50 dark:hover:bg-emerald-950";
          if (isEdge) look = "bg-emerald-600 font-semibold text-white";
          else if (inRange)
            look = "bg-emerald-100 dark:bg-emerald-900 dark:text-emerald-50";
          else if (booked)
            look =
              "bg-zinc-100 text-zinc-400 line-through dark:bg-zinc-800 dark:text-zinc-500";
          else if (disabled) look = "text-zinc-300 dark:text-zinc-700";
          return (
            <button
              key={day}
              type="button"
              disabled={disabled}
              aria-pressed={isEdge || inRange}
              aria-label={`${formatDay(day)}${booked ? ", booked" : ""}`}
              onClick={() => pick(day)}
              className={`flex aspect-square min-h-9 items-center justify-center rounded-md text-sm disabled:cursor-not-allowed ${look} ${
                day === today && !isEdge ? "ring-1 ring-emerald-600" : ""
              }`}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400">
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-3 rounded-sm bg-zinc-200 dark:bg-zinc-700" />
          Booked
        </span>
        <span aria-live="polite" className="font-medium text-foreground">
          {value.start === null && "Pick a start date"}
          {picking && "Now pick an end date"}
          {value.start !== null &&
            value.end !== null &&
            `${formatRange(value.start, value.end)} (${daysInRange(value.start, value.end)} ${
              daysInRange(value.start, value.end) === 1 ? "day" : "days"
            })`}
        </span>
      </div>
    </div>
  );
}
