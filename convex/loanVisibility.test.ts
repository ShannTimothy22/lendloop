// Audit case 5: an error must not tell someone whether a loan exists when
// they are not allowed to see that loan.
//
// Who may see a loan: its borrower, the owner of the tool, and admins (who
// have loans.listAll). Everyone else must get the same answer for a real
// loan id as for one that points at nothing.
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import {
  expectCode,
  june,
  onJune,
  pinClock,
  seedWorld,
  setup,
} from "./test.setup";

pinClock();

const ACTIONS = ["approve", "decline", "cancel", "markReturned"] as const;

/**
 * Bob's pending request and Bob's approved loan on Alice's tools, plus a loan
 * id that was real and has been deleted. Carol is not part of any of them.
 */
async function world() {
  const t = setup();
  const seeded = await seedWorld(t);
  const { alice, bob } = seeded;
  const ladderId = await alice.as.mutation(api.tools.create, {
    name: "Ladder",
    category: "other",
    condition: "good",
    description: "",
  });
  const pendingId = await bob.as.mutation(api.loans.request, {
    toolId: seeded.drillId,
    ...june(20, 22),
  });
  const approvedId = await bob.as.mutation(api.loans.request, {
    toolId: ladderId,
    ...june(20, 22),
  });
  await alice.as.mutation(api.loans.approve, { loanId: approvedId });
  const goneId = await bob.as.mutation(api.loans.request, {
    toolId: seeded.drillId,
    ...june(25, 26),
  });
  await t.run((ctx) => ctx.db.delete("loans", goneId));
  return { t, ...seeded, pendingId, approvedId, goneId };
}

describe("someone who is not part of a loan cannot find out that it exists", () => {
  test.each(ACTIONS)(
    "loans.%s answers a stranger the same for a real loan as for a missing one",
    async (action) => {
      const { carol, pendingId, approvedId, goneId } = await world();
      const answerFor = (loanId: typeof goneId) =>
        expectCode(
          carol.as.mutation(api.loans[action], { loanId }),
          "NOT_FOUND",
        );

      const missing = await answerFor(goneId);

      // Same code AND same message, whatever state the real loan is in, and
      // also once it has started (when cancel and markReturned change their
      // answer for the people involved).
      expect(await answerFor(pendingId)).toEqual(missing);
      expect(await answerFor(approvedId)).toEqual(missing);
      onJune(20);
      expect(await answerFor(pendingId)).toEqual(missing);
      expect(await answerFor(approvedId)).toEqual(missing);
    },
  );

  test("nothing changed as a result of the stranger's calls", async () => {
    const { t, carol, pendingId, approvedId } = await world();

    for (const action of ACTIONS) {
      for (const loanId of [pendingId, approvedId]) {
        await expectCode(
          carol.as.mutation(api.loans[action], { loanId }),
          "NOT_FOUND",
        );
      }
    }

    const statuses = await t.run(async (ctx) => [
      (await ctx.db.get("loans", pendingId))?.status,
      (await ctx.db.get("loans", approvedId))?.status,
    ]);
    expect(statuses).toEqual(["requested", "approved"]);
  });
});

describe("people who may see the loan still get the specific reason", () => {
  test("the borrower trying the owner's actions is told FORBIDDEN", async () => {
    const { bob, pendingId } = await world();

    for (const action of ["approve", "decline", "markReturned"] as const) {
      await expectCode(
        bob.as.mutation(api.loans[action], { loanId: pendingId }),
        "FORBIDDEN",
      );
    }
  });

  test("the owner trying to withdraw the borrower's pending request is told FORBIDDEN", async () => {
    const { alice, pendingId } = await world();

    await expectCode(
      alice.as.mutation(api.loans.cancel, { loanId: pendingId }),
      "FORBIDDEN",
    );
  });

  test("an admin, who can list every loan, is told FORBIDDEN rather than NOT_FOUND", async () => {
    const { dana, pendingId, approvedId, goneId } = await world();

    for (const action of ACTIONS) {
      for (const loanId of [pendingId, approvedId]) {
        await expectCode(
          dana.as.mutation(api.loans[action], { loanId }),
          "FORBIDDEN",
        );
      }
      // A loan that really is missing is NOT_FOUND for an admin too.
      await expectCode(
        dana.as.mutation(api.loans[action], { loanId: goneId }),
        "NOT_FOUND",
      );
    }
    // The existence the FORBIDDEN confirms is something she can already see.
    const visible = (await dana.as.query(api.loans.listAll, {})).map(
      (loan) => loan._id,
    );
    expect(visible).toEqual(expect.arrayContaining([pendingId, approvedId]));
  });
});
