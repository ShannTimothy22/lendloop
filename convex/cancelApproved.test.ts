import { describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  expectCode,
  june,
  onJune,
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

describe("cancelling an approved loan before it starts", () => {
  test("the borrower can back out", async () => {
    const { t, bob, loanId } = await approvedForLater();

    await bob.as.mutation(api.loans.cancel, { loanId });

    expect(await statusOf(t, loanId)).toBe("cancelled");
  });

  test("the owner can back out", async () => {
    const { t, alice, loanId } = await approvedForLater();

    await alice.as.mutation(api.loans.cancel, { loanId });

    expect(await statusOf(t, loanId)).toBe("cancelled");
  });

  test("a third user cannot, and neither can an admin or a signed-out caller", async () => {
    const { t, carol, dana, loanId } = await approvedForLater();

    // Carol is an uninvolved neighbor: she is refused without being told the
    // loan exists. Dana is an admin, who can see the loan but has no say in
    // other people's loans.
    await expectCode(
      carol.as.mutation(api.loans.cancel, { loanId }),
      "NOT_FOUND",
    );
    await expectCode(
      dana.as.mutation(api.loans.cancel, { loanId }),
      "FORBIDDEN",
    );
    await expectCode(
      t.mutation(api.loans.cancel, { loanId }),
      "UNAUTHENTICATED",
    );
    expect(await statusOf(t, loanId)).toBe("approved");
  });
});

describe("cancelling an approved loan once it has started", () => {
  test("nobody can: borrower and owner both get CONFLICT", async () => {
    const { t, alice, bob, loanId } = await approvedForLater();
    onJune(20);

    for (const party of [bob, alice]) {
      const error = await expectCode(
        party.as.mutation(api.loans.cancel, { loanId }),
        "CONFLICT",
      );
      expect(error.message).toMatch(/already started/i);
    }
    expect(await statusOf(t, loanId)).toBe("approved");
  });

  test("outsiders get the same answer as before the start date, not the date reason", async () => {
    const { carol, dana, loanId } = await approvedForLater();
    onJune(20);

    await expectCode(
      carol.as.mutation(api.loans.cancel, { loanId }),
      "NOT_FOUND",
    );
    await expectCode(
      dana.as.mutation(api.loans.cancel, { loanId }),
      "FORBIDDEN",
    );
  });

  test("'started' is the same moment markReturned uses: one stops where the other begins", async () => {
    // June 19, 09:59 UTC: the 20th has not begun in any time zone. The loan
    // can be cancelled and cannot be returned.
    const early = await approvedForLater();
    at(19, 9, 59);
    await expectCode(
      early.alice.as.mutation(api.loans.markReturned, { loanId: early.loanId }),
      "CONFLICT",
    );
    await early.bob.as.mutation(api.loans.cancel, { loanId: early.loanId });
    expect(await statusOf(early.t, early.loanId)).toBe("cancelled");

    // One minute later the 20th begins in UTC+14. Now it cannot be cancelled
    // and can be returned.
    const late = await approvedForLater();
    at(19, 10, 0);
    await expectCode(
      late.bob.as.mutation(api.loans.cancel, { loanId: late.loanId }),
      "CONFLICT",
    );
    await late.alice.as.mutation(api.loans.markReturned, {
      loanId: late.loanId,
    });
    expect(await statusOf(late.t, late.loanId)).toBe("returned");
  });
});

describe("after an approved loan is cancelled", () => {
  test("the freed days become bookable again", async () => {
    const { t, alice, bob, carol, drillId, loanId } = await approvedForLater();
    // Carol wants overlapping days. While Bob's loan is approved she cannot
    // even ask.
    await expectCode(
      carol.as.mutation(api.loans.request, { toolId: drillId, ...june(21, 23) }),
      "CONFLICT",
    );

    await bob.as.mutation(api.loans.cancel, { loanId });

    const carols = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(21, 23),
    });
    await alice.as.mutation(api.loans.approve, { loanId: carols });
    expect(await statusOf(t, carols)).toBe("approved");
  });

  test("a request that was pending behind it can now be approved", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    const bobs = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    const carols = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    await alice.as.mutation(api.loans.approve, { loanId: bobs });
    await expectCode(
      alice.as.mutation(api.loans.approve, { loanId: carols }),
      "CONFLICT",
    );

    await alice.as.mutation(api.loans.cancel, { loanId: bobs });

    await alice.as.mutation(api.loans.approve, { loanId: carols });
    expect(await statusOf(t, carols)).toBe("approved");
  });

  test("the same borrower can ask for those days again", async () => {
    const { t, bob, drillId, loanId } = await approvedForLater();
    await bob.as.mutation(api.loans.cancel, { loanId });

    const again = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    expect(await statusOf(t, again)).toBe("requested");
  });

  test("cancelled is final: it cannot be returned or cancelled again", async () => {
    const { t, alice, bob, loanId } = await approvedForLater();
    await alice.as.mutation(api.loans.cancel, { loanId });
    onJune(20);

    await expectCode(
      alice.as.mutation(api.loans.markReturned, { loanId }),
      "INVALID_STATE",
    );
    for (const party of [alice, bob]) {
      await expectCode(
        party.as.mutation(api.loans.cancel, { loanId }),
        "INVALID_STATE",
      );
    }
    expect(await statusOf(t, loanId)).toBe("cancelled");
  });
});

describe("the new power does not widen the old rules", () => {
  test("the owner still cannot cancel a PENDING request; they decline it", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    await expectCode(
      alice.as.mutation(api.loans.cancel, { loanId }),
      "FORBIDDEN",
    );
    expect(await statusOf(t, loanId)).toBe("requested");
  });

  test("the borrower can still withdraw a pending request at any time, even on its start date", async () => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    onJune(20);

    await bob.as.mutation(api.loans.cancel, { loanId });

    expect(await statusOf(t, loanId)).toBe("cancelled");
  });
});
