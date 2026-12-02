import { describe, expect, test } from "vitest";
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

// "Today" is 2026-06-15 for every test in this file.
pinClock();

type T = ReturnType<typeof setup>;
const loanRow = (t: T, loanId: Id<"loans">) =>
  t.run((ctx) => ctx.db.get("loans", loanId));
const allLoans = (t: T) => t.run((ctx) => ctx.db.query("loans").collect());

describe("loans.request", () => {
  test("creates a requested loan between the caller and the tool's owner", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);

    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    expect(await loanRow(t, loanId)).toMatchObject({
      toolId: drillId,
      borrowerId: bob.userId,
      ownerId: alice.userId,
      startDate: "2026-06-20",
      endDate: "2026-06-22",
      status: "requested",
    });
  });

  test("borrower, owner and status cannot be supplied by the client", async () => {
    const t = setup();
    const { bob, carol, drillId } = await seedWorld(t);
    const valid = { toolId: drillId, ...june(20, 22) };

    for (const forged of [
      { ...valid, borrowerId: carol.userId },
      { ...valid, ownerId: bob.userId },
      { ...valid, status: "approved" },
    ]) {
      // TypeScript allows extra properties on a variable, so this compiles;
      // it is the server-side argument validator that rejects the call.
      await expect(
        bob.as.mutation(api.loans.request, forged),
      ).rejects.toThrow(/borrowerId|ownerId|status/);
    }
    expect(await allLoans(t)).toEqual([]);
  });

  test("requires a signed-in user", async () => {
    const t = setup();
    const { drillId } = await seedWorld(t);

    await expectCode(
      t.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) }),
      "UNAUTHENTICATED",
    );
  });

  test("the tool must exist", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    await alice.as.mutation(api.tools.remove, { toolId: drillId });

    await expectCode(
      bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) }),
      "NOT_FOUND",
    );
  });

  test("you cannot request your own tool", async () => {
    const t = setup();
    const { alice, drillId } = await seedWorld(t);

    await expectCode(
      alice.as.mutation(api.loans.request, {
        toolId: drillId,
        ...june(20, 22),
      }),
      "FORBIDDEN",
    );
    expect(await allLoans(t)).toEqual([]);
  });

  test.each([
    ["not a date", { startDate: "next week", endDate: "2026-06-22" }],
    ["wrong format", { startDate: "2026-6-20", endDate: "2026-06-22" }],
    ["a day that does not exist", { startDate: "2026-06-20", endDate: "2026-06-31" }],
    ["end before start", { startDate: "2026-06-22", endDate: "2026-06-20" }],
    ["start in the past", { startDate: "2026-06-14", endDate: "2026-06-16" }],
    ["31 days", { startDate: "2026-06-20", endDate: "2026-07-20" }],
  ])("bad dates are rejected: %s", async (_label, dates) => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);

    await expectCode(
      bob.as.mutation(api.loans.request, { toolId: drillId, ...dates }),
      "INVALID_INPUT",
    );
    expect(await allLoans(t)).toEqual([]);
  });

  test.each([
    ["today", { startDate: "2026-06-15", endDate: "2026-06-15" }],
    ["exactly 30 days", { startDate: "2026-06-20", endDate: "2026-07-19" }],
  ])("dates at the limits are accepted: %s", async (_label, dates) => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...dates });
    expect(await allLoans(t)).toHaveLength(1);
  });

  test("dates overlapping an approved loan are rejected", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    const approved = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    await alice.as.mutation(api.loans.approve, { loanId: approved });

    // Sharing even one day (the 22nd) is an overlap.
    await expectCode(
      carol.as.mutation(api.loans.request, {
        toolId: drillId,
        ...june(22, 24),
      }),
      "CONFLICT",
    );
    // The day after is free.
    await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(23, 24),
    });
  });

  test("a merely requested loan does not block other requests", async () => {
    const t = setup();
    const { bob, carol, drillId } = await seedWorld(t);

    await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    expect(await allLoans(t)).toHaveLength(2);
  });
});

describe("who may change a loan", () => {
  async function pendingLoan() {
    const t = setup();
    const world = await seedWorld(t);
    const loanId = await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(20, 22),
    });
    return { t, ...world, loanId };
  }

  test.each(["approve", "decline", "markReturned"] as const)(
    "only the tool's owner can %s: not the borrower, a stranger or an admin",
    async (action) => {
      const { t, bob, carol, dana, loanId } = await pendingLoan();

      // Bob (the borrower) and Dana (an admin) may see this loan, so they
      // are told they are not allowed.
      for (const notOwner of [bob, dana]) {
        await expectCode(
          notOwner.as.mutation(api.loans[action], { loanId }),
          "FORBIDDEN",
        );
      }
      // Carol has no part in it. She is refused without being told the loan
      // exists (loanVisibility.test.ts).
      await expectCode(
        carol.as.mutation(api.loans[action], { loanId }),
        "NOT_FOUND",
      );
      await expectCode(
        t.mutation(api.loans[action], { loanId }),
        "UNAUTHENTICATED",
      );
      expect((await loanRow(t, loanId))?.status).toBe("requested");
    },
  );

  test("only the borrower can cancel a pending request: not the owner, a stranger or an admin", async () => {
    const { t, alice, carol, dana, loanId } = await pendingLoan();

    for (const notBorrower of [alice, dana]) {
      await expectCode(
        notBorrower.as.mutation(api.loans.cancel, { loanId }),
        "FORBIDDEN",
      );
    }
    // The stranger is refused without being told the loan exists.
    await expectCode(
      carol.as.mutation(api.loans.cancel, { loanId }),
      "NOT_FOUND",
    );
    await expectCode(
      t.mutation(api.loans.cancel, { loanId }),
      "UNAUTHENTICATED",
    );
    expect((await loanRow(t, loanId))?.status).toBe("requested");
  });

  test("the owner can approve, then mark returned", async () => {
    const { t, alice, loanId } = await pendingLoan();

    await alice.as.mutation(api.loans.approve, { loanId });
    expect((await loanRow(t, loanId))?.status).toBe("approved");

    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId });
    expect((await loanRow(t, loanId))?.status).toBe("returned");
  });

  test("the owner can decline", async () => {
    const { t, alice, loanId } = await pendingLoan();

    await alice.as.mutation(api.loans.decline, { loanId });
    expect((await loanRow(t, loanId))?.status).toBe("declined");
  });

  test("the borrower can cancel their own request", async () => {
    const { t, bob, loanId } = await pendingLoan();

    await bob.as.mutation(api.loans.cancel, { loanId });
    expect((await loanRow(t, loanId))?.status).toBe("cancelled");
  });
});

describe("approving overlapping requests", () => {
  test("the second approve for overlapping dates fails", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    // Both requests are made while nothing is approved, so both are accepted.
    const first = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    const second = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(21, 23),
    });

    await alice.as.mutation(api.loans.approve, { loanId: first });
    await expectCode(
      alice.as.mutation(api.loans.approve, { loanId: second }),
      "CONFLICT",
    );

    expect((await loanRow(t, first))?.status).toBe("approved");
    expect((await loanRow(t, second))?.status).toBe("requested");
  });

  test("a second approve for different dates succeeds", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    const first = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    const second = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(23, 25),
    });

    await alice.as.mutation(api.loans.approve, { loanId: first });
    await alice.as.mutation(api.loans.approve, { loanId: second });

    expect((await loanRow(t, second))?.status).toBe("approved");
  });
});

// The helper is tested exhaustively in loanStatus.test.ts. These go through
// the public mutations, as the right person each time, to show that being
// authorized does not let you skip the state machine.
describe("illegal transitions through the public mutations throw INVALID_STATE", () => {
  type Action = "approve" | "decline" | "cancel" | "markReturned";

  test.each<[string, Action[], Action]>([
    ["requested -> returned", [], "markReturned"],
    ["approved -> approved", ["approve"], "approve"],
    ["approved -> declined", ["approve"], "decline"],
    // approved -> cancelled is a legal transition since bookings can be
    // called off before they start; its rules (who, and until when) are in
    // cancelApproved.test.ts.
    ["declined -> approved", ["decline"], "approve"],
    ["declined -> declined", ["decline"], "decline"],
    ["declined -> cancelled", ["decline"], "cancel"],
    ["declined -> returned", ["decline"], "markReturned"],
    ["cancelled -> approved", ["cancel"], "approve"],
    ["cancelled -> declined", ["cancel"], "decline"],
    ["cancelled -> cancelled", ["cancel"], "cancel"],
    ["cancelled -> returned", ["cancel"], "markReturned"],
    ["returned -> approved", ["approve", "markReturned"], "approve"],
    ["returned -> declined", ["approve", "markReturned"], "decline"],
    ["returned -> cancelled", ["approve", "markReturned"], "cancel"],
    ["returned -> returned", ["approve", "markReturned"], "markReturned"],
  ])("%s", async (_label, history, illegal) => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    // cancel is the borrower's action; the other three are the owner's.
    const actor = (action: Action) => (action === "cancel" ? bob : alice);
    for (const step of history) {
      if (step === "markReturned") onJune(20);
      await actor(step).as.mutation(api.loans[step], { loanId });
    }
    const before = (await loanRow(t, loanId))?.status;

    await expectCode(
      actor(illegal).as.mutation(api.loans[illegal], { loanId }),
      "INVALID_STATE",
    );
    expect((await loanRow(t, loanId))?.status).toBe(before);
  });
});
