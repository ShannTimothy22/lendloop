import { describe, expect, test } from "vitest";
import { LIST_LIMIT, OPEN_PROBLEMS_LIMIT } from "../../convex/limits";
import {
  ADMIN_TABS,
  PREVIEW_ROWS,
  countLabel,
  isCapped,
  nextTab,
  previewRows,
} from "./adminLists";

const rows = (count: number) => Array.from({ length: count }, (_, index) => index);

describe("previewRows: a long list starts short", () => {
  test("a list that fits is shown whole, with nothing hidden", () => {
    expect(previewRows(rows(0), false)).toEqual({ shown: [], hidden: 0 });
    expect(previewRows(rows(3), false)).toEqual({ shown: rows(3), hidden: 0 });
    expect(previewRows(rows(PREVIEW_ROWS), false)).toEqual({
      shown: rows(PREVIEW_ROWS),
      hidden: 0,
    });
  });

  test("a longer list shows its first rows, in order, and says how many are hidden", () => {
    const { shown, hidden } = previewRows(rows(50), false);

    expect(shown).toEqual(rows(PREVIEW_ROWS));
    expect(hidden).toBe(50 - PREVIEW_ROWS);
  });

  test("one row over the limit is simply shown: 'show 1 more' would be sillier than the row", () => {
    expect(previewRows(rows(PREVIEW_ROWS + 1), false)).toEqual({
      shown: rows(PREVIEW_ROWS + 1),
      hidden: 0,
    });
    expect(previewRows(rows(PREVIEW_ROWS + 2), false).hidden).toBe(2);
  });

  test("asked for everything, it shows everything", () => {
    expect(previewRows(rows(200), true)).toEqual({ shown: rows(200), hidden: 0 });
  });
});

describe("countLabel and isCapped: honest about the server's cap", () => {
  test("below the cap the count is the count", () => {
    expect(countLabel(0, LIST_LIMIT)).toBe("0");
    expect(countLabel(37, LIST_LIMIT)).toBe("37");
    expect(isCapped(37, LIST_LIMIT)).toBe(false);
  });

  test("at the cap there may be more than was sent, so it says 'or more'", () => {
    expect(countLabel(LIST_LIMIT, LIST_LIMIT)).toBe(`${LIST_LIMIT}+`);
    expect(isCapped(LIST_LIMIT, LIST_LIMIT)).toBe(true);
    expect(countLabel(OPEN_PROBLEMS_LIMIT, OPEN_PROBLEMS_LIMIT)).toBe(
      `${OPEN_PROBLEMS_LIMIT}+`,
    );
  });

  test("the caps are the ones the server uses", () => {
    expect(LIST_LIMIT).toBe(200);
    expect(OPEN_PROBLEMS_LIMIT).toBe(20);
  });
});

describe("the admin tabs", () => {
  test("Automation comes first: 'is anything wrong?' is the first thing shown", () => {
    expect(ADMIN_TABS.map((tab) => tab.id)).toEqual([
      "automation",
      "loans",
      "listings",
      "people",
    ]);
    expect(ADMIN_TABS.map((tab) => tab.label)).toEqual([
      "Automation",
      "Loans",
      "Listings",
      "People",
    ]);
  });

  test("arrow keys move between tabs and wrap around", () => {
    expect(nextTab("automation", "ArrowRight")).toBe("loans");
    expect(nextTab("loans", "ArrowLeft")).toBe("automation");
    expect(nextTab("people", "ArrowRight")).toBe("automation");
    expect(nextTab("automation", "ArrowLeft")).toBe("people");
  });

  test("Home and End jump to the first and last tab", () => {
    expect(nextTab("listings", "Home")).toBe("automation");
    expect(nextTab("loans", "End")).toBe("people");
  });

  test("any other key leaves the tabs alone", () => {
    for (const key of ["Enter", " ", "Tab", "a", "ArrowDown", "Escape"]) {
      expect(nextTab("loans", key), key).toBeNull();
    }
  });
});
