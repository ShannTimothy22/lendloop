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

const allLoans = (t: ReturnType<typeof setup>) =>
  t.run((ctx) => ctx.db.query("loans").collect());

describe("one open request per person, tool and day", () => {
  test("a second request for overlapping days fails while the first is pending", async () => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);
    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    // Same days, and a range that shares only the 22nd.
    for (const dates of [june(20, 22), june(22, 24)]) {
      const error = await expectCode(
        bob.as.mutation(api.loans.request, { toolId: drillId, ...dates }),
        "CONFLICT",
      );
      expect(error.message).toMatch(/you already have a request/i);
    }
    expect(await allLoans(t)).toHaveLength(1);
  });

  test("it also fails while the first is approved, with the same clear message", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const first = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    await alice.as.mutation(api.loans.approve, { loanId: first });

    const error = await expectCode(
      bob.as.mutation(api.loans.request, { toolId: drillId, ...june(21, 23) }),
      "CONFLICT",
    );
    // Not the generic "already booked": it is the caller's own loan.
    expect(error.message).toMatch(/you already have a request/i);
  });

  test("requests for other days stay allowed", async () => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);
    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(23, 24) });

    expect(await allLoans(t)).toHaveLength(2);
  });

  test("the same days on a different tool are allowed", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const ladderId = await alice.as.mutation(api.tools.create, {
      name: "Ladder",
      category: "other",
      condition: "good",
      description: "",
    });
    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    await bob.as.mutation(api.loans.request, { toolId: ladderId, ...june(20, 22) });

    expect(await allLoans(t)).toHaveLength(2);
  });

  test("another person can still ask for the same days", async () => {
    const t = setup();
    const { bob, carol, drillId } = await seedWorld(t);
    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    await carol.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    expect(await allLoans(t)).toHaveLength(2);
  });

  test.each(["cancel", "decline"] as const)(
    "once the first request is closed (%s), the same days can be requested again",
    async (action) => {
      const t = setup();
      const { alice, bob, drillId } = await seedWorld(t);
      const first = await bob.as.mutation(api.loans.request, {
        toolId: drillId,
        ...june(20, 22),
      });
      const actor = action === "cancel" ? bob : alice;
      await actor.as.mutation(api.loans[action], { loanId: first });

      await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

      const loans = await allLoans(t);
      expect(loans.map((loan) => loan.status).sort()).toEqual(
        [action === "cancel" ? "cancelled" : "declined", "requested"].sort(),
      );
    },
  );

  test("a returned loan does not block asking for those days again", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const first = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    await alice.as.mutation(api.loans.approve, { loanId: first });
    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId: first });

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });
  });
});
