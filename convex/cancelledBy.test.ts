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

// ---------------------------------------------------------------------------
// Showing it: the three loan lists say who cancelled, as a role.
// ---------------------------------------------------------------------------

describe("the people on the loan, and admins, are told who cancelled", () => {
  type World = Awaited<ReturnType<typeof pendingLoan>>;
  /** What each of the three views says about the (one) loan. */
  async function seenBy({ alice, bob, dana }: World) {
    const [borrower] = await bob.as.query(api.loans.myRequests, {});
    const [owner] = await alice.as.query(api.loans.incoming, {});
    const [admin] = await dana.as.query(api.loans.listAll, {});
    return { borrower, owner, admin };
  }
  const who = (views: Awaited<ReturnType<typeof seenBy>>) => ({
    borrower: views.borrower.cancelledBy,
    owner: views.owner.cancelledBy,
    admin: views.admin.cancelledBy,
  });
  const everyone = (role: string) => ({ borrower: role, owner: role, admin: role });

  test("the borrower withdrew: all three views say 'borrower'", async () => {
    const world = await pendingLoan();

    await world.bob.as.mutation(api.loans.cancel, { loanId: world.loanId });

    expect(who(await seenBy(world))).toEqual(everyone("borrower"));
  });

  test("the owner cancelled a booking: all three say 'owner'", async () => {
    const world = await pendingLoan();
    await world.alice.as.mutation(api.loans.approve, { loanId: world.loanId });

    await world.alice.as.mutation(api.loans.cancel, { loanId: world.loanId });

    expect(who(await seenBy(world))).toEqual(everyone("owner"));
  });

  test("an admin removed the listing: all three say 'admin', and nothing says which admin", async () => {
    const world = await pendingLoan();

    await world.dana.as.mutation(api.tools.remove, { toolId: world.drillId });

    const views = await seenBy(world);
    expect(who(views)).toEqual(everyone("admin"));
    // A role, not a person: neither party learns that it was Dana.
    for (const view of [views.borrower, views.owner]) {
      const wire = JSON.stringify(view);
      expect(wire).not.toContain("Dana");
      expect(wire).not.toContain(world.dana.userId);
    }
  });

  test("the field is the role and nothing more: a cancelled loan gains exactly one key", async () => {
    const world = await pendingLoan();
    const before = await seenBy(world);

    await world.bob.as.mutation(api.loans.cancel, { loanId: world.loanId });

    const after = await seenBy(world);
    for (const view of ["borrower", "owner", "admin"] as const) {
      expect(before[view]).not.toHaveProperty("cancelledBy");
      expect(Object.keys(after[view]).sort()).toEqual(
        [...Object.keys(before[view]), "cancelledBy"].sort(),
      );
      expect(["borrower", "owner", "admin"]).toContain(after[view].cancelledBy);
    }
  });

  test("a loan that is not cancelled never carries it, whatever its state", async () => {
    const pending = await pendingLoan();
    expect(who(await seenBy(pending))).toEqual({});

    const approved = await pendingLoan();
    await approved.alice.as.mutation(api.loans.approve, { loanId: approved.loanId });
    expect(who(await seenBy(approved))).toEqual({});

    onJune(20);
    await approved.alice.as.mutation(api.loans.markReturned, { loanId: approved.loanId });
    expect(who(await seenBy(approved))).toEqual({});

    const declined = await pendingLoan();
    await declined.alice.as.mutation(api.loans.decline, { loanId: declined.loanId });
    expect(who(await seenBy(declined))).toEqual({});
  });

  test("a loan cancelled before this was recorded simply says nothing", async () => {
    const world = await pendingLoan();
    await world.bob.as.mutation(api.loans.cancel, { loanId: world.loanId });
    // An older row: cancelled, with no record of by whom.
    await world.t.run((ctx) =>
      ctx.db.patch("loans", world.loanId, { cancelledBy: undefined }),
    );

    const views = await seenBy(world);

    expect(views.borrower.status).toBe("cancelled");
    for (const view of [views.borrower, views.owner, views.admin]) {
      expect(view).not.toHaveProperty("cancelledBy");
    }
  });

  test("an uninvolved neighbor still sees no loan at all", async () => {
    const world = await pendingLoan();
    await world.bob.as.mutation(api.loans.cancel, { loanId: world.loanId });

    expect(await world.carol.as.query(api.loans.myRequests, {})).toEqual([]);
    expect(await world.carol.as.query(api.loans.incoming, {})).toEqual([]);
    await expectCode(world.carol.as.query(api.loans.listAll, {}), "FORBIDDEN");
  });
});
