import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import {
  expectCode,
  june,
  onJune,
  pinClock,
  seedWorld,
  setup,
  signIn,
} from "./test.setup";

pinClock();

const keysOf = (value: object) => Object.keys(value).sort();

/**
 * seedWorld plus one loan in every interesting state:
 *   - Bob has an approved loan on Alice's drill (June 20-22)
 *   - Carol has a pending request on Alice's drill (June 25-26)
 *   - Alice has a pending request on Bob's tent
 */
async function seedLoans() {
  const t = setup();
  const world = await seedWorld(t);
  const { alice, bob, carol, drillId } = world;
  const tentId = await bob.as.mutation(api.tools.create, {
    name: "Tent",
    category: "camping",
    condition: "fair",
    description: "Sleeps four",
  });
  const approved = await bob.as.mutation(api.loans.request, {
    toolId: drillId,
    ...june(20, 22),
  });
  await alice.as.mutation(api.loans.approve, { loanId: approved });
  const pending = await carol.as.mutation(api.loans.request, {
    toolId: drillId,
    ...june(25, 26),
  });
  const aliceWantsTent = await alice.as.mutation(api.loans.request, {
    toolId: tentId,
    ...june(18, 19),
  });
  return { t, ...world, tentId, approved, pending, aliceWantsTent };
}

describe("tools.list", () => {
  test("requires a signed-in, registered user", async () => {
    const t = setup();

    await expectCode(t.query(api.tools.list, {}), "UNAUTHENTICATED");
    await expectCode(
      t.withIdentity({ name: "Stranger" }).query(api.tools.list, {}),
      "NOT_REGISTERED",
    );
  });

  test("returns every tool with exactly the fields the board shows", async () => {
    const { carol, drillId, tentId } = await seedLoans();

    const tools = await carol.as.query(api.tools.list, {});

    expect(tools.map((tool) => tool._id).sort()).toEqual(
      [drillId, tentId].sort(),
    );
    for (const tool of tools) {
      expect(keysOf(tool)).toEqual([
        "_id",
        "availability",
        "bookedRanges",
        "category",
        "condition",
        "description",
        "isMine",
        "myOpenRequests",
        "name",
        "ownerName",
        "ownerTrusted",
      ]);
    }
  });

  test("myOpenRequests holds only the caller's own open requests, as dates and status", async () => {
    const { alice, bob, carol, dana, drillId, tentId } = await seedLoans();
    const openRequests = async (
      person: typeof alice,
      toolId: typeof drillId,
    ) =>
      (await person.as.query(api.tools.list, {})).find(
        (tool) => tool._id === toolId,
      )?.myOpenRequests;

    // The drill has Bob's approved loan and Carol's pending request. Each of
    // them sees their own and not the other's.
    expect(await openRequests(bob, drillId)).toEqual([
      { startDate: "2026-06-20", endDate: "2026-06-22", status: "approved" },
    ]);
    expect(await openRequests(carol, drillId)).toEqual([
      { startDate: "2026-06-25", endDate: "2026-06-26", status: "requested" },
    ]);
    // Someone with no request sees none, and so does the owner: requests made
    // BY others on your tool are not "your requests".
    expect(await openRequests(dana, drillId)).toEqual([]);
    expect(await openRequests(alice, drillId)).toEqual([]);
    expect(await openRequests(alice, tentId)).toEqual([
      { startDate: "2026-06-18", endDate: "2026-06-19", status: "requested" },
    ]);
  });

  test("myOpenRequests drops a request once it is closed", async () => {
    const { alice, bob, carol, drillId, approved, pending } = await seedLoans();
    const drillFor = async (person: typeof alice) =>
      (await person.as.query(api.tools.list, {})).find(
        (tool) => tool._id === drillId,
      );

    await carol.as.mutation(api.loans.cancel, { loanId: pending });
    expect((await drillFor(carol))?.myOpenRequests).toEqual([]);

    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId: approved });
    expect((await drillFor(bob))?.myOpenRequests).toEqual([]);
  });

  test("shows the owner's name and trusted badge, and which tools are mine", async () => {
    const { alice, bob, dana, drillId } = await seedLoans();
    await dana.as.mutation(api.users.setTrustedLender, {
      targetUserId: alice.userId,
      trusted: true,
    });

    const forBob = await bob.as.query(api.tools.list, {});
    const drill = forBob.find((tool) => tool._id === drillId);
    const tent = forBob.find((tool) => tool.name === "Tent");

    expect(drill).toMatchObject({
      ownerName: "Alice",
      ownerTrusted: true,
      isMine: false,
    });
    expect(tent).toMatchObject({
      ownerName: "Bob",
      ownerTrusted: false,
      isMine: true,
    });
  });

  test("filters by category", async () => {
    const { carol } = await seedLoans();

    const camping = await carol.as.query(api.tools.list, {
      category: "camping",
    });
    const kitchen = await carol.as.query(api.tools.list, {
      category: "kitchen",
    });

    expect(camping.map((tool) => tool.name)).toEqual(["Tent"]);
    expect(kitchen).toEqual([]);
  });

  test("availability follows approved loans, not pending requests", async () => {
    const { alice, carol, drillId, approved } = await seedLoans();
    const find = async () =>
      (await carol.as.query(api.tools.list, {})).find(
        (tool) => tool._id === drillId,
      );

    // The drill has one approved loan and one pending request.
    expect(await find()).toMatchObject({
      availability: "booked",
      bookedRanges: [{ startDate: "2026-06-20", endDate: "2026-06-22" }],
    });
    // The tent only has a pending request, so it is still available.
    expect(
      (await carol.as.query(api.tools.list, {})).find(
        (tool) => tool.name === "Tent",
      ),
    ).toMatchObject({ availability: "available", bookedRanges: [] });

    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId: approved });
    expect(await find()).toMatchObject({
      availability: "available",
      bookedRanges: [],
    });
  });
});

describe("tools.listPublic with loans", () => {
  test("leaves out booked tools and still returns only name and category", async () => {
    const { t, alice, approved } = await seedLoans();

    expect(await t.query(api.tools.listPublic, {})).toEqual([
      { name: "Tent", category: "camping" },
    ]);

    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId: approved });
    const afterReturn = await t.query(api.tools.listPublic, {});
    expect(afterReturn.map((tool) => tool.name).sort()).toEqual([
      "Drill",
      "Tent",
    ]);
    for (const tool of afterReturn) {
      expect(keysOf(tool)).toEqual(["category", "name"]);
    }
  });
});

describe("tools.myListings", () => {
  test("returns only the caller's tools", async () => {
    const { alice, bob, carol } = await seedLoans();

    const mine = await alice.as.query(api.tools.myListings, {});
    expect(mine.map((tool) => tool.name)).toEqual(["Drill"]);
    expect(keysOf(mine[0])).toEqual([
      "_id",
      "availability",
      "bookedRanges",
      "category",
      "condition",
      "description",
      "name",
    ]);
    expect(mine[0].availability).toBe("booked");

    expect(
      (await bob.as.query(api.tools.myListings, {})).map((tool) => tool.name),
    ).toEqual(["Tent"]);
    expect(await carol.as.query(api.tools.myListings, {})).toEqual([]);
  });

  test("requires a signed-in user", async () => {
    const t = setup();
    await expectCode(t.query(api.tools.myListings, {}), "UNAUTHENTICATED");
  });
});

describe("loans.myRequests", () => {
  test("returns only requests the caller made", async () => {
    const { alice, bob, carol, dana } = await seedLoans();

    const bobs = await bob.as.query(api.loans.myRequests, {});
    expect(bobs).toHaveLength(1);
    expect(bobs[0]).toMatchObject({
      toolName: "Drill",
      ownerName: "Alice",
      startDate: "2026-06-20",
      endDate: "2026-06-22",
      status: "approved",
    });
    expect(keysOf(bobs[0])).toEqual([
      "_id",
      "activity",
      "endDate",
      "ownerName",
      "startDate",
      "status",
      "toolName",
    ]);

    expect(
      (await carol.as.query(api.loans.myRequests, {})).map((l) => l.status),
    ).toEqual(["requested"]);
    expect(
      (await alice.as.query(api.loans.myRequests, {})).map((l) => l.toolName),
    ).toEqual(["Tent"]);
    // Being an admin does not put other people's requests in "mine".
    expect(await dana.as.query(api.loans.myRequests, {})).toEqual([]);
  });

  test("a loan whose tool was removed is kept, with toolName null", async () => {
    const { alice, bob, carol, drillId, approved, pending } = await seedLoans();
    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId: approved });
    await alice.as.mutation(api.loans.decline, { loanId: pending });
    await alice.as.mutation(api.tools.remove, { toolId: drillId });

    expect(await bob.as.query(api.loans.myRequests, {})).toMatchObject([
      { toolName: null, status: "returned" },
    ]);
    expect(await carol.as.query(api.loans.myRequests, {})).toMatchObject([
      { toolName: null, status: "declined" },
    ]);
  });

  test("requires a signed-in user", async () => {
    const t = setup();
    await expectCode(t.query(api.loans.myRequests, {}), "UNAUTHENTICATED");
  });
});

describe("loans.incoming", () => {
  test("returns only requests for the caller's own tools", async () => {
    const { alice, bob, carol } = await seedLoans();

    const forAlice = await alice.as.query(api.loans.incoming, {});
    expect(
      forAlice.map((l) => [l.borrowerName, l.status]).sort(),
    ).toEqual([
      ["Bob", "approved"],
      ["Carol", "requested"],
    ]);
    expect(keysOf(forAlice[0])).toEqual([
      "_id",
      "activity",
      "borrowerName",
      "endDate",
      "startDate",
      "status",
      "toolName",
    ]);

    expect(
      (await bob.as.query(api.loans.incoming, {})).map((l) => l.borrowerName),
    ).toEqual(["Alice"]);
    expect(await carol.as.query(api.loans.incoming, {})).toEqual([]);
  });

  test("requires a signed-in user", async () => {
    const t = setup();
    await expectCode(t.query(api.loans.incoming, {}), "UNAUTHENTICATED");
  });
});

describe("loans.listAll", () => {
  test("is FORBIDDEN for regular users, including the people in the loans", async () => {
    const { t, alice, bob, carol } = await seedLoans();

    for (const user of [alice, bob, carol]) {
      await expectCode(user.as.query(api.loans.listAll, {}), "FORBIDDEN");
    }
    await expectCode(t.query(api.loans.listAll, {}), "UNAUTHENTICATED");
  });

  test("works for an admin and shows every loan", async () => {
    const { dana } = await seedLoans();

    const all = await dana.as.query(api.loans.listAll, {});

    expect(
      all.map((l) => [l.toolName, l.ownerName, l.borrowerName, l.status]).sort(),
    ).toEqual([
      ["Drill", "Alice", "Bob", "approved"],
      ["Drill", "Alice", "Carol", "requested"],
      ["Tent", "Bob", "Alice", "requested"],
    ]);
    expect(keysOf(all[0])).toEqual([
      "_id",
      "activity",
      "borrowerName",
      "endDate",
      "ownerName",
      "startDate",
      "status",
      "toolName",
    ]);
  });
});

describe("no query returns another user's email", () => {
  test("every list query, as every kind of user, is free of emails and token identifiers", async () => {
    const { t, alice, bob, carol, dana } = await seedLoans();
    const people = { Alice: alice, Bob: bob, Carol: carol, Dana: dana };

    // The emails really are on file, otherwise this test would prove nothing.
    for (const [name, person] of Object.entries(people)) {
      expect((await person.as.query(api.users.me, {})).email).toBe(
        `${name.toLowerCase()}@example.com`,
      );
    }

    const results: Record<string, unknown> = {
      "anonymous tools.listPublic": await t.query(api.tools.listPublic, {}),
    };
    for (const [name, person] of Object.entries(people)) {
      results[`${name} tools.list`] = await person.as.query(api.tools.list, {});
      results[`${name} tools.myListings`] = await person.as.query(
        api.tools.myListings,
        {},
      );
      results[`${name} loans.myRequests`] = await person.as.query(
        api.loans.myRequests,
        {},
      );
      results[`${name} loans.incoming`] = await person.as.query(
        api.loans.incoming,
        {},
      );
    }
    results["Dana loans.listAll"] = await dana.as.query(api.loans.listAll, {});

    for (const [label, result] of Object.entries(results)) {
      const wire = JSON.stringify(result);
      expect(wire, label).not.toContain("@");
      expect(wire, label).not.toMatch(/email/i);
      // signIn uses "clerk|<name>" as the JWT subject, which is part of
      // tokenIdentifier; it must not appear either.
      expect(wire, label).not.toContain("clerk|");
      expect(wire, label).not.toMatch(/tokenIdentifier/i);
    }
  });

  test("users.me returns the caller's own email and nobody else's", async () => {
    const t = setup();
    const alice = await signIn(t, "Alice");
    await signIn(t, "Bob");

    const me = JSON.stringify(await alice.as.query(api.users.me, {}));

    expect(me).toContain("alice@example.com");
    expect(me).not.toContain("bob@example.com");
  });
});
