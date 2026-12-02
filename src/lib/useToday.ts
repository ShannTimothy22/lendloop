"use client";

import { useSyncExternalStore } from "react";
import { localToday } from "./days";

const subscribe = () => () => {};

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
