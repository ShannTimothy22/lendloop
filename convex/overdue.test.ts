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

// Every test starts on 2026-06-15 12:00 UTC and moves the clock from there.
pinClock();

const at = (day: number, hourUtc: number) =>
  vi.setSystemTime(Date.UTC(2026, 5, day, hourUtc));

type T = ReturnType<typeof setup>;
const statusOf = (t: T, loanId: Id<"loans">) =>
  t.run(async (ctx) => (await ctx.db.get("loans", loanId))?.status);

/**
 * Bob borrows Alice's drill for June 16-17 and never brings it back. Carol
 * asked for June 25-26 while everything was still fine, so her request is
 * pending. Alice also owns a ladder that nobody has borrowed.
 */
async function drillNotReturned() {
  const t = setup();
  const world = await seedWorld(t);
  const { alice, bob, carol, drillId } = world;
  const ladderId = await alice.as.mutation(api.tools.create, {
    name: "Ladder",
    category: "other",
    condition: "good",
    description: "",
  });
  const bobsLoan = await bob.as.mutation(api.loans.request, {
    toolId: drillId,
    ...june(16, 17),
  });
  await alice.as.mutation(api.loans.approve, { loanId: bobsLoan });
  const carolsRequest = await carol.as.mutation(api.loans.request, {
    toolId: drillId,
    ...june(25, 26),
  });
  return { t, ...world, ladderId, bobsLoan, carolsRequest };
}

describe("an approved loan past its end date that is not returned", () => {
  test("blocks new requests for that tool, even for dates that do not overlap", async () => {
    const { t, dana, drillId } = await drillNotReturned();
    at(20, 12); // the 17th is long over; the drill is still with Bob

    // June 28-29 overlaps nothing on the calendar, but the drill is not there.
    await expectCode(
      dana.as.mutation(api.loans.request, { toolId: drillId, ...june(28, 29) }),
      "CONFLICT",
    );

    const loans = await t.run((ctx) => ctx.db.query("loans").collect());
    expect(loans).toHaveLength(2);
  });

  test("blocks approving a request that was already pending", async () => {
    const { t, alice, carolsRequest } = await drillNotReturned();
    at(20, 12);

    await expectCode(
      alice.as.mutation(api.loans.approve, { loanId: carolsRequest }),
      "CONFLICT",
    );
    expect(await statusOf(t, carolsRequest)).toBe("requested");
  });

  test("stops blocking as soon as it is marked returned", async () => {
    const { t, alice, dana, drillId, bobsLoan, carolsRequest } =
      await drillNotReturned();
    at(20, 12);

    await alice.as.mutation(api.loans.markReturned, { loanId: bobsLoan });

    await dana.as.mutation(api.loans.request, { toolId: drillId, ...june(28, 29) });
    await alice.as.mutation(api.loans.approve, { loanId: carolsRequest });
    expect(await statusOf(t, carolsRequest)).toBe("approved");
  });

  test("does not affect the owner's other tools", async () => {
    const { dana, ladderId } = await drillNotReturned();
    at(20, 12);

    await dana.as.mutation(api.loans.request, { toolId: ladderId, ...june(28, 29) });
  });

  test("'passed' means over in every time zone, like 'not in the past'", async () => {
    const { alice, dana, drillId, carolsRequest } = await drillNotReturned();

    // June 18, 08:00 UTC: it is still June 17 in the latest time zone, so the
    // loan's last day is not over everywhere yet. Nothing is blocked.
    at(18, 8);
    await dana.as.mutation(api.loans.request, { toolId: drillId, ...june(28, 29) });

    // June 18, 12:00 UTC: June 17 has now ended everywhere. Blocked.
    at(18, 12);
    await expectCode(
      dana.as.mutation(api.loans.request, { toolId: drillId, ...june(21, 22) }),
      "CONFLICT",
    );
    await expectCode(
      alice.as.mutation(api.loans.approve, { loanId: carolsRequest }),
      "CONFLICT",
    );
  });

  test("a loan that is still within its dates only blocks overlapping days", async () => {
    const { dana, drillId } = await drillNotReturned();
    at(17, 12); // Bob's last day; not overdue

    await dana.as.mutation(api.loans.request, { toolId: drillId, ...june(28, 29) });
    await expectCode(
      dana.as.mutation(api.loans.request, { toolId: drillId, ...june(17, 18) }),
      "CONFLICT",
    );
  });
});
