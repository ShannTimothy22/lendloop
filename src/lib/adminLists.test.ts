import { describe, expect, test } from "vitest";
import {
  AUTOMATION_LOG_LIMIT,
  LIST_LIMIT,
  OPEN_PROBLEMS_LIMIT,
} from "../../convex/limits";
import {
  ADMIN_TABS,
  PAGE_SIZE,
  countLabel,
  isCapped,
  matchesSearch,
  nextTab,
  paginate,
} from "./adminLists";

const rows = (count: number) => Array.from({ length: count }, (_, index) => index);

describe("paginate: one page of a list at a time", () => {
  test("an empty list is one empty page", () => {
    expect(paginate([], 1)).toEqual({
      rows: [],
      page: 1,
      pageCount: 1,
      first: 0,
      last: 0,
      total: 0,
    });
  });

  test("a list that fits on one page is that page", () => {
    expect(paginate(rows(PAGE_SIZE), 1)).toEqual({
      rows: rows(PAGE_SIZE),
      page: 1,
      pageCount: 1,
      first: 1,
      last: PAGE_SIZE,
      total: PAGE_SIZE,
    });
  });

  test("pages are consecutive slices, in order, and the last one may be short", () => {
    const all = rows(25);

    expect(paginate(all, 1, 10)).toMatchObject({ rows: rows(10), first: 1, last: 10, pageCount: 3 });
    expect(paginate(all, 2, 10)).toMatchObject({
      rows: all.slice(10, 20),
      first: 11,
      last: 20,
    });
    expect(paginate(all, 3, 10)).toMatchObject({
      rows: all.slice(20),
      first: 21,
      last: 25,
      total: 25,
    });
  });

  test("every row is on exactly one page", () => {
    const all = rows(73);
    const seen = [];
    for (let page = 1; page <= paginate(all, 1).pageCount; page++) {
      seen.push(...paginate(all, page).rows);
    }

    expect(seen).toEqual(all);
  });

  test("a page that no longer exists falls back to the nearest one that does", () => {
    // The list got shorter (a search, or rows removed) while on a later page.
    expect(paginate(rows(25), 99, 10)).toMatchObject({ page: 3, first: 21 });
    expect(paginate(rows(5), 4, 10)).toMatchObject({ page: 1, rows: rows(5) });
    expect(paginate([], 7, 10).page).toBe(1);
  });

  test("nonsense page numbers are treated as the first page", () => {
    for (const page of [0, -3, Number.NaN, Number.POSITIVE_INFINITY * 0]) {
      expect(paginate(rows(25), page, 10).page).toBe(1);
    }
    expect(paginate(rows(25), 2.9, 10).page).toBe(2);
  });
});

describe("matchesSearch: the search boxes on the admin lists", () => {
  const loan = ["Cordless drill", "Alice Chen", "Bob Martin"];

  test("an empty search matches everything", () => {
    expect(matchesSearch(loan, "")).toBe(true);
    expect(matchesSearch(loan, "   ")).toBe(true);
    expect(matchesSearch([], "")).toBe(true);
  });

  test("finds a tool or a person, whatever the capitals, by part of a word", () => {
    expect(matchesSearch(loan, "drill")).toBe(true);
    expect(matchesSearch(loan, "ALICE")).toBe(true);
    expect(matchesSearch(loan, "mart")).toBe(true);
    expect(matchesSearch(loan, "ladder")).toBe(false);
  });

  test("several words must all be found, in any field and any order", () => {
    expect(matchesSearch(loan, "drill alice")).toBe(true);
    expect(matchesSearch(loan, "bob  cordless")).toBe(true);
    expect(matchesSearch(loan, "drill carol")).toBe(false);
  });

  test("accents do not matter either way", () => {
    expect(matchesSearch(["José Álvarez"], "jose alvarez")).toBe(true);
    expect(matchesSearch(["Jose Alvarez"], "José")).toBe(true);
  });

  test("missing fields are skipped, not matched", () => {
    expect(matchesSearch([null, undefined, "Tent"], "tent")).toBe(true);
    expect(matchesSearch([null, undefined], "null")).toBe(false);
    expect(matchesSearch([null, undefined], "undefined")).toBe(false);
  });

  test("what is typed is text, not a pattern", () => {
    for (const query of ["(", "[a-z", ".*", "\\", "drill+", "?"]) {
      expect(() => matchesSearch(loan, query)).not.toThrow();
    }
    expect(matchesSearch(loan, ".*")).toBe(false);
    expect(matchesSearch(["4-person tent (green)"], "(green)")).toBe(true);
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
    expect(AUTOMATION_LOG_LIMIT).toBe(200);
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
