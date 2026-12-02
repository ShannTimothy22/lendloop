// Who cancelled a loan is recorded on the loan, and it is always worked out
// by the server from who is calling. No function accepts it as an argument.
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  expectCode,
  june,
  makeAdmin,
  onJune,
  pinClock,
  seedWorld,
  setup,
} from "./test.setup";

pinClock();

type T = ReturnType<typeof setup>;
const loanRow = (t: T, loanId: Id<"loans">) =>
  t.run((ctx) => ctx.db.get("loans", loanId));

async function pendingLoan() {
  const t = setup();
  const world = await seedWorld(t);
  const loanId = await world.bob.as.mutation(api.loans.request, {
    toolId: world.drillId,
    ...june(20, 22),
  });
  return { t, ...world, loanId };
}

describe("loans record who cancelled them", () => {
  test("the borrower withdrawing a pending request: borrower", async () => {
    const { t, bob, loanId } = await pendingLoan();

    await bob.as.mutation(api.loans.cancel, { loanId });

    expect(await loanRow(t, loanId)).toMatchObject({
      status: "cancelled",
      cancelledBy: "borrower",
    });
  });

  test("the borrower backing out of an approved booking: borrower", async () => {
    const { t, alice, bob, loanId } = await pendingLoan();
    await alice.as.mutation(api.loans.approve, { loanId });

    await bob.as.mutation(api.loans.cancel, { loanId });

    expect((await loanRow(t, loanId))?.cancelledBy).toBe("borrower");
  });

  test("the owner backing out of an approved booking: owner", async () => {
    const { t, alice, loanId } = await pendingLoan();
    await alice.as.mutation(api.loans.approve, { loanId });

    await alice.as.mutation(api.loans.cancel, { loanId });

    expect((await loanRow(t, loanId))?.cancelledBy).toBe("owner");
  });

  test("an admin removing the listing: admin, on every pending request", async () => {
    const { t, carol, dana, drillId, loanId } = await pendingLoan();
    const second = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(24, 25),
    });

    await dana.as.mutation(api.tools.remove, { toolId: drillId });

    expect((await loanRow(t, loanId))?.cancelledBy).toBe("admin");
    expect((await loanRow(t, second))?.cancelledBy).toBe("admin");
  });

  test("an admin removing their OWN listing still counts as an admin removal", async () => {
    // A plain owner is refused while requests are pending; it is the admin
    // role that lets this through, so that is what is recorded.
    const { t, alice, loanId, drillId } = await pendingLoan();
    await makeAdmin(t, alice.userId);

    await alice.as.mutation(api.tools.remove, { toolId: drillId });

    expect((await loanRow(t, loanId))?.cancelledBy).toBe("admin");
  });
});

describe("cancelledBy is only ever set by a cancellation", () => {
  test("approving, declining and returning leave it unset", async () => {
    const approved = await pendingLoan();
    await approved.alice.as.mutation(api.loans.approve, {
      loanId: approved.loanId,
    });
    expect(await loanRow(approved.t, approved.loanId)).not.toHaveProperty(
      "cancelledBy",
    );

    onJune(20);
    await approved.alice.as.mutation(api.loans.markReturned, {
      loanId: approved.loanId,
    });
    expect(await loanRow(approved.t, approved.loanId)).not.toHaveProperty(
      "cancelledBy",
    );

    const declined = await pendingLoan();
    await declined.alice.as.mutation(api.loans.decline, {
      loanId: declined.loanId,
    });
    expect(await loanRow(declined.t, declined.loanId)).not.toHaveProperty(
      "cancelledBy",
    );
  });

  test("a new request has none, and one cannot be supplied", async () => {
    const { t, bob, drillId, loanId } = await pendingLoan();
    expect(await loanRow(t, loanId)).not.toHaveProperty("cancelledBy");

    const forged = {
      toolId: drillId,
      ...june(27, 28),
      cancelledBy: "owner",
    };
    await expect(
      bob.as.mutation(api.loans.request, forged),
    ).rejects.toThrow(/cancelledBy/);
  });
});

describe("the caller cannot choose what is recorded", () => {
  test.each(["owner", "admin", "borrower"])(
    "loans.cancel rejects a cancelledBy argument (%s) and cancels nothing",
    async (cancelledBy) => {
      const { t, bob, loanId } = await pendingLoan();
      const forged = { loanId, cancelledBy };

      // Extra properties compile on a variable; the server validator rejects.
      await expect(
        bob.as.mutation(api.loans.cancel, forged),
      ).rejects.toThrow(/cancelledBy/);

      expect(await loanRow(t, loanId)).toMatchObject({ status: "requested" });
      expect(await loanRow(t, loanId)).not.toHaveProperty("cancelledBy");
    },
  );

  test("tools.remove rejects it too", async () => {
    const { t, dana, drillId, loanId } = await pendingLoan();
    const forged = { toolId: drillId, cancelledBy: "borrower" };

    await expect(
      dana.as.mutation(api.tools.remove, forged),
    ).rejects.toThrow(/cancelledBy/);

    expect((await loanRow(t, loanId))?.status).toBe("requested");
  });

  test("a refused cancellation records nothing", async () => {
    const { t, alice, carol, loanId } = await pendingLoan();

    // The owner may not withdraw a pending request; a stranger may do nothing.
    await expectCode(alice.as.mutation(api.loans.cancel, { loanId }), "FORBIDDEN");
    await expectCode(carol.as.mutation(api.loans.cancel, { loanId }), "NOT_FOUND");

    expect(await loanRow(t, loanId)).not.toHaveProperty("cancelledBy");
  });
});
