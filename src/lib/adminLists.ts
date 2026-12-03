// The logic behind the Admin page's layout: which tab, how much of a long
// list to show, and how to label a count. Pure functions, so they can be
// tested without a browser. Nothing here decides what an admin may see; the
// server does that (adminQuery in convex/functions.ts).

export type AdminTabId = "automation" | "loans" | "listings" | "people";

/**
 * In this order. Automation is first because it answers the question an
 * admin opens the page with: is anything wrong?
 */
export const ADMIN_TABS: readonly { id: AdminTabId; label: string }[] = [
  { id: "automation", label: "Automation" },
  { id: "loans", label: "Loans" },
  { id: "listings", label: "Listings" },
  { id: "people", label: "People" },
];

/**
 * The tab a key press moves to, or null if the key does nothing here. The
 * usual keys for a row of tabs: left and right (wrapping), Home and End.
 */
export function nextTab(current: AdminTabId, key: string): AdminTabId | null {
  const index = ADMIN_TABS.findIndex((tab) => tab.id === current);
  const last = ADMIN_TABS.length - 1;
  switch (key) {
    case "ArrowRight":
      return ADMIN_TABS[index === last ? 0 : index + 1].id;
    case "ArrowLeft":
      return ADMIN_TABS[index === 0 ? last : index - 1].id;
    case "Home":
      return ADMIN_TABS[0].id;
    case "End":
      return ADMIN_TABS[last].id;
    default:
      return null;
  }
}

/** How many rows of a long list are shown before "Show all". */
export const PREVIEW_ROWS = 8;

/**
 * The rows to draw, and how many are held back behind "Show all". A list is
 * only shortened when that hides at least two rows.
 */
export function previewRows<Row>(
  rows: Row[],
  showAll: boolean,
  limit = PREVIEW_ROWS,
): { shown: Row[]; hidden: number } {
  if (showAll || rows.length <= limit + 1) {
    return { shown: rows, hidden: 0 };
  }
  return { shown: rows.slice(0, limit), hidden: rows.length - limit };
}

/**
 * Whether a list is as long as the server will ever send, which means there
 * may be more rows than these.
 */
export function isCapped(length: number, cap: number): boolean {
  return length >= cap;
}

/** "37", or "200+" when the list may have been cut off at the cap. */
export function countLabel(length: number, cap: number): string {
  return isCapped(length, cap) ? `${cap}+` : String(length);
}
