// The logic behind the Admin page's layout: which tab, which page of a list,
// which rows match a search, and how to label a count. Pure functions, so
// they can be tested without a browser. Nothing here decides what an admin
// may see; the server does that (adminQuery in convex/functions.ts).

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

/** Rows per page on the admin lists. */
export const PAGE_SIZE = 10;

/**
 * One page of a list. `page` counts from 1 and is corrected if it is out of
 * range, which happens when the list shrinks under the reader (a search
 * narrows it, or live data removes rows) while they are on a later page.
 *
 * `first` and `last` are the positions of the rows shown, for "11–20 of 37".
 */
export function paginate<Row>(
  rows: Row[],
  page: number,
  size = PAGE_SIZE,
): {
  rows: Row[];
  page: number;
  pageCount: number;
  first: number;
  last: number;
  total: number;
} {
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const wanted = Number.isFinite(page) ? Math.floor(page) : 1;
  const current = Math.min(Math.max(wanted, 1), pageCount);
  const start = (current - 1) * size;
  const shown = rows.slice(start, start + size);
  return {
    rows: shown,
    page: current,
    pageCount,
    first: total === 0 ? 0 : start + 1,
    last: start + shown.length,
    total,
  };
}

/** Lower case, without accents: "José" and "jose" compare equal. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
}

/**
 * Whether a row matches what was typed in a search box. Every word typed
 * must appear in at least one of the row's fields; capitals and accents are
 * ignored, and a word may be part of a longer one ("dri" finds "drill").
 * What is typed is compared as plain text, never used as a pattern.
 *
 * This runs in the browser over rows the server already sent to this admin.
 * It narrows what is drawn; it is not an access check and nothing typed here
 * reaches the server.
 */
export function matchesSearch(
  fields: readonly (string | null | undefined)[],
  query: string,
): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return true;
  }
  const texts = fields
    .filter((field): field is string => typeof field === "string")
    .map(fold);
  return words.every((word) => texts.some((text) => text.includes(word)));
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
