import { describe, expect, test } from "vitest";
import { cancelledNote } from "./loanLabels";

const NAMES = { owner: "Alice", borrower: "Bob" };

describe("cancelledNote: who cancelled, in the words of whoever is reading", () => {
  test("the borrower reading their own requests", () => {
    expect(cancelledNote("borrower", "borrower", NAMES)).toBe("You cancelled this request.");
    expect(cancelledNote("owner", "borrower", NAMES)).toBe("Alice cancelled this booking.");
    expect(cancelledNote("admin", "borrower", NAMES)).toBe(
      "Cancelled because an admin removed the listing.",
    );
  });

  test("the owner reading requests for their tools", () => {
    expect(cancelledNote("borrower", "owner", NAMES)).toBe("Bob cancelled this request.");
    expect(cancelledNote("owner", "owner", NAMES)).toBe("You cancelled this booking.");
    expect(cancelledNote("admin", "owner", NAMES)).toBe(
      "Cancelled because an admin removed the listing.",
    );
  });

  test("an admin reading all loans: roles, since both names are already on the card", () => {
    expect(cancelledNote("borrower", "admin", NAMES)).toBe("Cancelled by the borrower.");
    expect(cancelledNote("owner", "admin", NAMES)).toBe("Cancelled by the owner.");
    expect(cancelledNote("admin", "admin", NAMES)).toBe(
      "Cancelled because an admin removed the listing.",
    );
  });

  test("an admin is never named, to anyone", () => {
    for (const viewer of ["borrower", "owner", "admin"] as const) {
      const text = cancelledNote("admin", viewer, { ...NAMES, admin: "Dana" } as typeof NAMES);
      expect(text).not.toMatch(/Dana|Alice|Bob/);
    }
  });

  test("a missing name falls back to the role", () => {
    expect(cancelledNote("owner", "borrower", {})).toBe("The owner cancelled this booking.");
    expect(cancelledNote("borrower", "owner", {})).toBe("The borrower cancelled this request.");
  });

  test("an older loan with no record of who cancelled gets the plain sentence", () => {
    for (const viewer of ["borrower", "owner", "admin"] as const) {
      expect(cancelledNote(undefined, viewer, NAMES)).toBe("This request was cancelled.");
    }
  });
});
