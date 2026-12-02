import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  expectCode,
  june,
  pinClock,
  seedWorld,
  setup,
} from "./test.setup";

// "Now" starts as 2026-06-15 12:00 UTC.
pinClock();

const at = (day: number, hourUtc: number, minute = 0) =>
  vi.setSystemTime(Date.UTC(2026, 5, day, hourUtc, minute));

type T = ReturnType<typeof setup>;
const statusOf = (t: T, loanId: Id<"loans">) =>
  t.run(async (ctx) => (await ctx.db.get("loans", loanId))?.status);

/** Bob's loan of Alice's drill for June 20-22, approved on the 15th. */
async function approvedForLater() {
  const t = setup();
  const world = await seedWorld(t);
  const loanId = await world.bob.as.mutation(api.loans.request, {
    toolId: world.drillId,
    ...june(20, 22),
  });
  await world.alice.as.mutation(api.loans.approve, { loanId });
  return { t, ...world, loanId };
}

describe("loans.markReturned before the loan has started", () => {
  test("is refused: a tool that has not gone out cannot come back", async () => {
    const { t, alice, loanId } = await approvedForLater();

    // Still the 15th; the loan starts on the 20th.
    const error = await expectCode(
      alice.as.mutation(api.loans.markReturned, { loanId }),
      "CONFLICT",
    );
    expect(error.message).toMatch(/not started/i);
    expect(await statusOf(t, loanId)).toBe("approved");
  });

  test("is allowed from the start date on", async () => {
    const { t, alice, loanId } = await approvedForLater();
    at(20, 12);

    await alice.as.mutation(api.loans.markReturned, { loanId });

    expect(await statusOf(t, loanId)).toBe("returned");
  });

  test("'started' means the start date has begun somewhere on Earth", async () => {
    const { t, alice, loanId } = await approvedForLater();

    // June 19, 09:59 UTC: even in the earliest time zone (UTC+14) it is still
    // the 19th. Refused.
    at(19, 9, 59);
    await expectCode(
      alice.as.mutation(api.loans.markReturned, { loanId }),
      "CONFLICT",
    );

    // One minute later June 20 begins in UTC+14, so an owner there may
    // already have handed the tool over and got it back. Allowed.
    at(19, 10, 0);
    await alice.as.mutation(api.loans.markReturned, { loanId });
    expect(await statusOf(t, loanId)).toBe("returned");
  });

  test("a loan that is not approved still reports INVALID_STATE, whatever the date", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    await expectCode(
      alice.as.mutation(api.loans.markReturned, { loanId }),
      "INVALID_STATE",
    );
  });

  test("the date rule does not let anyone but the owner through", async () => {
    const { bob, carol, loanId } = await approvedForLater();
    at(20, 12);

    // The borrower is told he may not; the stranger is not even told the
    // loan exists. Neither gets the date-dependent answer.
    await expectCode(
      bob.as.mutation(api.loans.markReturned, { loanId }),
      "FORBIDDEN",
    );
    await expectCode(
      carol.as.mutation(api.loans.markReturned, { loanId }),
      "NOT_FOUND",
    );
  });
});
