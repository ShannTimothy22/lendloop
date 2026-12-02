/// <reference types="vite/client" />
import { describe, expect, test } from "vitest";
import type { Id } from "./_generated/dataModel";
import {
  LOAN_TRANSITIONS,
  transitionLoan,
  type LoanStatus,
} from "./loanStatus";
import { expectCode, setup } from "./test.setup";

const STATUSES = Object.keys(LOAN_TRANSITIONS) as LoanStatus[];

/** Inserts a loan directly in the given status, bypassing the mutations. */
async function seedLoan(t: ReturnType<typeof setup>, status: LoanStatus) {
  return await t.run(async (ctx) => {
    const user = (name: string) =>
      ctx.db.insert("users", {
        tokenIdentifier: `test|${name}`,
        name,
        role: "user",
        trustedLender: false,
      });
    const ownerId = await user("Owner");
    const borrowerId = await user("Borrower");
    const toolId = await ctx.db.insert("tools", {
      ownerId,
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
    });
    return await ctx.db.insert("loans", {
      toolId,
      ownerId,
      borrowerId,
      startDate: "2026-06-20",
      endDate: "2026-06-22",
      status,
    });
  });
}

const statusOf = (t: ReturnType<typeof setup>, loanId: Id<"loans">) =>
  t.run(async (ctx) => (await ctx.db.get("loans", loanId))?.status);

describe("the transition table is exactly the specified one", () => {
  test("requested -> approved | declined | cancelled; approved -> returned | cancelled", () => {
    expect(LOAN_TRANSITIONS).toEqual({
      requested: ["approved", "declined", "cancelled"],
      approved: ["returned", "cancelled"],
      declined: [],
      cancelled: [],
      returned: [],
    });
  });
});

// Every one of the 25 from/to pairs is exercised against a real row: the 5
// allowed ones must change the status, the other 20 must throw INVALID_STATE
// and leave the row untouched. The expected outcome of each pair is spelled
// out here rather than read from LOAN_TRANSITIONS, so widening the table by
// accident fails this test as well as the one above.
const ALLOWED = new Set([
  "requested -> approved",
  "requested -> declined",
  "requested -> cancelled",
  "approved -> returned",
  "approved -> cancelled",
]);
describe.each(STATUSES)("transitionLoan from %s", (from) => {
  test.each(STATUSES)(`${from} -> %s`, async (to) => {
    const t = setup();
    const loanId = await seedLoan(t, from);
    const attempt = t.run(async (ctx) => {
      const loan = await ctx.db.get("loans", loanId);
      await transitionLoan(ctx, loan!, to, "owner");
    });

    if (ALLOWED.has(`${from} -> ${to}`)) {
      await attempt;
      expect(await statusOf(t, loanId)).toBe(to);
    } else {
      await expectCode(attempt, "INVALID_STATE");
      expect(await statusOf(t, loanId)).toBe(from);
    }
  });
});

// Tripwire: loan rows may only be written in two places. This reads the
// source of every deployed module and fails if another file starts writing
// loans directly instead of going through transitionLoan.
describe("only loanStatus.ts changes a loan", () => {
  const sources = import.meta.glob<string>(["./*.ts", "!./*.*.ts"], {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const filesMatching = (pattern: RegExp) =>
    Object.entries(sources)
      .filter(([, source]) => pattern.test(source))
      .map(([file]) => file)
      .sort();

  test("patch/replace of loans happens only in loanStatus.ts", () => {
    expect(filesMatching(/\.(patch|replace)\(\s*"loans"/)).toEqual([
      "./loanStatus.ts",
    ]);
  });

  test("loans are created only in loans.ts and deleted nowhere", () => {
    expect(filesMatching(/\.insert\(\s*"loans"/)).toEqual(["./loans.ts"]);
    expect(filesMatching(/\.delete\(\s*"loans"/)).toEqual([]);
  });
});
