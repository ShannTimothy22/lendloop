"use client";

import { useSyncExternalStore } from "react";
import { latestToday } from "../../convex/dates";
import { localToday } from "./days";

const subscribe = () => () => {};
const latestTodayNow = () => latestToday(Date.now());

/**
 * Today's date in the viewer's time zone, or null while the page is being
 * prerendered on the server.
 *
 * The server must not answer this: the pages are prerendered at build time
 * (Next.js refuses to read the clock then), and the server does not know the
 * viewer's time zone anyway. useSyncExternalStore gives the server render
 * null and the browser the real date, without a hydration mismatch.
 */
export function useToday(): string | null {
  return useSyncExternalStore(subscribe, localToday, () => null);
}

/**
 * The date in the furthest-ahead time zone, which is the date the server
 * goes by when it decides whether a loan has started (latestToday in
 * convex/dates.ts, the same function, imported rather than copied). The
 * views use it to avoid offering "Cancel booking" in the hours when the
 * server would already refuse it. Null while prerendering, like useToday.
 */
export function useLatestToday(): string | null {
  return useSyncExternalStore(subscribe, latestTodayNow, () => null);
}
