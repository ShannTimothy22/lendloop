import { describe, expect, test, vi } from "vitest";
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

/** Lets a minute pass, so "changed after I last looked" is unambiguous. */
const aMinuteLater = () => vi.setSystemTime(Date.now() + 60_000);

type Person = Awaited<ReturnType<typeof seedWorld>>["alice"];
const counts = (person: Person) => person.as.query(api.loans.navCounts, {});

describe("loans.navCounts: incomingPending", () => {
  test("counts requests on my tools that are waiting for my answer", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    expect((await counts(alice)).incomingPending).toBe(0);

    const bobs = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    const carols = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(25, 26),
    });
    expect((await counts(alice)).incomingPending).toBe(2);
    // They are waiting on Alice, not on the people who asked.
    expect((await counts(bob)).incomingPending).toBe(0);

    await alice.as.mutation(api.loans.approve, { loanId: bobs });
    expect((await counts(alice)).incomingPending).toBe(1);
    await carol.as.mutation(api.loans.cancel, { loanId: carols });
    expect((await counts(alice)).incomingPending).toBe(0);
  });
});

describe("loans.navCounts: requestUpdates", () => {
  test("a request I just made is not an update", async () => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    expect((await counts(bob)).requestUpdates).toBe(0);
  });

  test("counts my requests whose status changed since I last looked, until I look", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    await bob.as.mutation(api.loans.markRequestsSeen, {});

    aMinuteLater();
    await alice.as.mutation(api.loans.approve, { loanId });
    expect((await counts(bob)).requestUpdates).toBe(1);
    // It is Bob's update only.
    expect((await counts(alice)).requestUpdates).toBe(0);
    expect((await counts(carol)).requestUpdates).toBe(0);

    aMinuteLater();
    await bob.as.mutation(api.loans.markRequestsSeen, {});
    expect((await counts(bob)).requestUpdates).toBe(0);

    // A later change counts again.
    aMinuteLater();
    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId });
    expect((await counts(bob)).requestUpdates).toBe(1);
  });

  test("a decline and an admin removal both show up for the borrower", async () => {
    const t = setup();
    const { alice, bob, carol, dana, drillId } = await seedWorld(t);
    const bobs = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(25, 26),
    });
    await bob.as.mutation(api.loans.markRequestsSeen, {});
    await carol.as.mutation(api.loans.markRequestsSeen, {});

    aMinuteLater();
    await alice.as.mutation(api.loans.decline, { loanId: bobs });
    expect((await counts(bob)).requestUpdates).toBe(1);

    // Dana (admin) removes the listing, which cancels Carol's pending request.
    aMinuteLater();
    await dana.as.mutation(api.tools.remove, { toolId: drillId });
    expect((await counts(carol)).requestUpdates).toBe(1);
  });

  test("marking seen only ever affects the caller", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    aMinuteLater();
    await alice.as.mutation(api.loans.approve, { loanId });

    // Carol looking at her own tab does not clear Bob's badge...
    aMinuteLater();
    await carol.as.mutation(api.loans.markRequestsSeen, {});
    expect((await counts(bob)).requestUpdates).toBe(1);

    // ...and there is no argument to aim it at someone else.
    const forged = { userId: bob.userId };
    await expect(
      // @ts-expect-error markRequestsSeen takes no arguments.
      carol.as.mutation(api.loans.markRequestsSeen, forged),
    ).rejects.toThrow(/userId/);
    expect((await counts(bob)).requestUpdates).toBe(1);
  });
});

describe("loans.navCounts and markRequestsSeen require a signed-in user", () => {
  test("anonymous callers are rejected", async () => {
    const t = setup();

    await expectCode(t.query(api.loans.navCounts, {}), "UNAUTHENTICATED");
    await expectCode(
      t.mutation(api.loans.markRequestsSeen, {}),
      "UNAUTHENTICATED",
    );
  });

  test("navCounts returns exactly two numbers", async () => {
    const t = setup();
    const { alice } = await seedWorld(t);

    expect(await counts(alice)).toEqual({
      incomingPending: 0,
      requestUpdates: 0,
    });
  });
});
