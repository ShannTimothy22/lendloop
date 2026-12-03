/// <reference types="vite/client" />
// Edge-case audit. The numbers match the audit list; cases that an older test
// already covers are not repeated here (see the table in the commit message).
// Every call goes straight to the function, as a hostile client would, never
// through the form.
import { ConvexError } from "convex/values";
import { describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  expectCode,
  june,
  makeAdmin,
  pinClock,
  seedWorld,
  setup,
  signIn,
} from "./test.setup";

// "Now" starts as 2026-06-15 12:00 UTC.
pinClock();

const at = (day: number, hourUtc: number, minute = 0) =>
  vi.setSystemTime(Date.UTC(2026, 5, day, hourUtc, minute));

type T = ReturnType<typeof setup>;
const allTools = (t: T) => t.run((ctx) => ctx.db.query("tools").collect());
const allLoans = (t: T) => t.run((ctx) => ctx.db.query("loans").collect());
const statusOf = (t: T, loanId: Id<"loans">) =>
  t.run(async (ctx) => (await ctx.db.get("loans", loanId))?.status);

const drill = {
  name: "Drill",
  category: "power_tools",
  condition: "good",
  description: "18V cordless",
} as const;

/** "ok" for a call that succeeded, otherwise its ConvexError code. */
function outcome(result: PromiseSettledResult<unknown>): string {
  if (result.status === "fulfilled") return "ok";
  return result.reason instanceof ConvexError
    ? (result.reason.data as { code: string }).code
    : `unexpected: ${String(result.reason)}`;
}

// ---------------------------------------------------------------------------
// 1. Tool text that is blank or far too long
// ---------------------------------------------------------------------------

describe("1. tool name and description limits", () => {
  const badNames: [string, string][] = [
    ["only spaces", "     "],
    ["only tabs and line breaks", "\t\n\r\n"],
    ["only non-breaking and ideographic spaces", " 　 "],
    ["10,000 characters", "x".repeat(10_000)],
  ];

  test.each(badNames)("create rejects a name that is %s", async (_label, name) => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");

    await expectCode(
      alice.mutation(api.tools.create, { ...drill, name }),
      "INVALID_INPUT",
    );
    expect(await allTools(t)).toEqual([]);
  });

  test("create rejects a 10,000 character description", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");

    await expectCode(
      alice.mutation(api.tools.create, {
        ...drill,
        description: "x".repeat(10_000),
      }),
      "INVALID_INPUT",
    );
    expect(await allTools(t)).toEqual([]);
  });

  test.each([...badNames.map(([label, name]) => [label, { name }] as const),
    ["a 10,000 character description", { description: "x".repeat(10_000) }] as const,
  ])("update rejects %s and leaves the listing as it was", async (_label, bad) => {
    const t = setup();
    const { alice, drillId } = await seedWorld(t);

    await expectCode(
      alice.as.mutation(api.tools.update, { toolId: drillId, ...drill, ...bad }),
      "INVALID_INPUT",
    );
    expect(await allTools(t)).toMatchObject([
      { name: "Drill", description: "18V cordless" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 2. Text in other scripts, emoji, and markup
// ---------------------------------------------------------------------------

describe("2. names and descriptions are stored and returned as plain text, unchanged", () => {
  const texts: [string, string, string][] = [
    ["emoji", "🔧 Drill 🔩", "Works 👍🏽, ask the 👨‍👩‍👧‍👦 next door"],
    ["Arabic", "مثقاب كهربائي", "مثقاب لاسلكي ١٨ فولت"],
    ["Japanese", "電動ドリル", "18Vコードレス、予備バッテリー付き"],
    [
      "HTML",
      "<img src=x onerror=alert(1)>",
      `<script>alert("x")</script> & <b>bold</b> 'single' "double" &lt;`,
    ],
  ];

  test.each(texts)("%s", async (_label, name, description) => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");
    const { as: bob } = await signIn(t, "Bob");

    const toolId = await alice.mutation(api.tools.create, {
      ...drill,
      name,
      description,
    });

    // In the database, on the signed-in board and on the public page the text
    // is exactly what was sent: nothing is stripped, escaped or re-encoded on
    // the way in or out. Escaping is the job of whatever renders it.
    expect(await allTools(t)).toMatchObject([{ name, description }]);
    expect(await bob.query(api.tools.list, {})).toMatchObject([
      { _id: toolId, name, description },
    ]);
    expect(await t.query(api.tools.listPublic, {})).toEqual([
      { name, category: "power_tools" },
    ]);

    // The same holds when the text arrives through update.
    await alice.mutation(api.tools.update, {
      toolId,
      ...drill,
      name: "Drill",
      description: "",
    });
    await alice.mutation(api.tools.update, { toolId, ...drill, name, description });
    expect(await allTools(t)).toMatchObject([{ name, description }]);
  });

  test("limits count the way the form's maxLength does (UTF-16 units)", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");
    const named = (name: string) =>
      alice.mutation(api.tools.create, { ...drill, name });

    // Japanese and Arabic letters count as one each: 80 fit, 81 do not.
    await named("あ".repeat(80));
    await expectCode(named("あ".repeat(81)), "INVALID_INPUT");
    await named("م".repeat(80));
    await expectCode(named("م".repeat(81)), "INVALID_INPUT");

    // An emoji outside the basic plane counts as two, so 40 fit and 41 do
    // not. The limit is therefore never looser than it looks: nobody can
    // store more than 80 units by choosing "wide" characters.
    await named("🔧".repeat(40));
    await expectCode(named("🔧".repeat(41)), "INVALID_INPUT");

    const described = (description: string) =>
      alice.mutation(api.tools.create, { ...drill, description });
    await described("語".repeat(500));
    await expectCode(described("語".repeat(501)), "INVALID_INPUT");
  });
});

// ---------------------------------------------------------------------------
// 3. Loan dates that are not real, not in the format, or out of range
// ---------------------------------------------------------------------------

describe("3. bad loan dates, with the clock in January so none is rejected for being past", () => {
  // Called before the backend is created: the in-memory backend, like the
  // real one, never lets time run backwards once something is committed.
  const inJanuary = () => vi.setSystemTime(Date.UTC(2026, 0, 15, 12));

  test.each([
    ["2026-02-30 as the end", "2026-02-27", "2026-02-30", /real calendar days/],
    ["2026-02-30 as the start", "2026-02-30", "2026-03-02", /real calendar days/],
    ["2026-13-01", "2026-13-01", "2026-13-02", /real calendar days/],
    ["02/12/2026", "02/12/2026", "03/12/2026", /real calendar days/],
    ["a real date in the wrong format", "2026-02-12", "12/02/2026", /real calendar days/],
    ["end before start", "2026-02-12", "2026-02-10", /end date cannot be before/],
    ["a 31-day range", "2026-03-01", "2026-03-31", /at most 30 days/],
  ])("%s is rejected", async (_label, startDate, endDate, reason) => {
    inJanuary();
    const t = setup();
    const { bob, drillId } = await seedWorld(t);

    const error = await expectCode(
      bob.as.mutation(api.loans.request, { toolId: drillId, startDate, endDate }),
      "INVALID_INPUT",
    );
    // The message proves it was rejected for THIS reason, not another.
    expect(error.message).toMatch(reason);
    expect(await allLoans(t)).toEqual([]);
  });

  test("a 30-day range right next to those is accepted", async () => {
    inJanuary();
    const t = setup();
    const { bob, drillId } = await seedWorld(t);

    await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      startDate: "2026-03-01",
      endDate: "2026-03-30",
    });
    expect(await allLoans(t)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 5. Ids that do not exist, or belong to another table
// ---------------------------------------------------------------------------

describe("5. well-formed ids that point at nothing", () => {
  const LOAN_ACTIONS = ["approve", "decline", "cancel", "markReturned"] as const;

  /** A loan id and a tool id that were real a moment ago and are gone now. */
  async function withGoneIds() {
    const t = setup();
    const world = await seedWorld(t);
    const goneLoanId = await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(20, 22),
    });
    const goneToolId = await world.alice.as.mutation(api.tools.create, {
      ...drill,
      name: "Ladder",
    });
    await t.run(async (ctx) => {
      await ctx.db.delete("loans", goneLoanId);
      await ctx.db.delete("tools", goneToolId);
    });
    return { t, ...world, goneLoanId, goneToolId };
  }

  test.each(LOAN_ACTIONS)(
    "loans.%s with a loan id that does not exist: NOT_FOUND, for anyone signed in",
    async (action) => {
      const { alice, bob, carol, dana, goneLoanId } = await withGoneIds();

      for (const caller of [alice, bob, carol, dana]) {
        const error = await expectCode(
          caller.as.mutation(api.loans[action], { loanId: goneLoanId }),
          "NOT_FOUND",
        );
        expect(error.message).toBe("Loan not found.");
      }
    },
  );

  test.each(LOAN_ACTIONS)(
    "loans.%s with an id from another table is refused by the validator",
    async (action) => {
      const { t, alice, drillId } = await withGoneIds();
      const pending = await allLoans(t);

      for (const wrongId of [drillId, alice.userId]) {
        await expect(
          alice.as.mutation(api.loans[action], {
            loanId: wrongId as unknown as Id<"loans">,
          }),
        ).rejects.toThrow(/Expected ID for table "loans"/);
      }
      // Not an id at all: the same refusal, before any handler code runs.
      await expect(
        alice.as.mutation(api.loans[action], {
          loanId: "not-an-id" as unknown as Id<"loans">,
        }),
      ).rejects.toThrow(/Validator error/);
      expect(await allLoans(t)).toEqual(pending);
    },
  );

  test("tools.update and tools.remove with a tool id that does not exist: NOT_FOUND", async () => {
    const { alice, dana, goneToolId } = await withGoneIds();

    // Dana is an admin: being allowed to remove any listing does not turn a
    // missing one into anything but NOT_FOUND.
    for (const caller of [alice, dana]) {
      await expectCode(
        caller.as.mutation(api.tools.remove, { toolId: goneToolId }),
        "NOT_FOUND",
      );
    }
    await expectCode(
      alice.as.mutation(api.tools.update, { toolId: goneToolId, ...drill }),
      "NOT_FOUND",
    );
  });

  test("tools.update and tools.remove with an id from another table are refused by the validator", async () => {
    const { t, alice, bob, drillId } = await withGoneIds();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    for (const wrongId of [loanId, alice.userId]) {
      const toolId = wrongId as unknown as Id<"tools">;
      await expect(
        alice.as.mutation(api.tools.remove, { toolId }),
      ).rejects.toThrow(/Expected ID for table "tools"/);
      await expect(
        alice.as.mutation(api.tools.update, { toolId, ...drill }),
      ).rejects.toThrow(/Expected ID for table "tools"/);
    }
    expect(await allTools(t)).toHaveLength(1);
    expect(await allLoans(t)).toHaveLength(1);
  });

  test("users.setTrustedLender with a user id that does not exist, or a tool id", async () => {
    const t = setup();
    const { dana, drillId } = await seedWorld(t);
    const gone = await signIn(t, "Gone");
    await t.run((ctx) => ctx.db.delete("users", gone.userId));

    await expectCode(
      dana.as.mutation(api.users.setTrustedLender, {
        targetUserId: gone.userId,
        trusted: true,
      }),
      "NOT_FOUND",
    );
    await expect(
      dana.as.mutation(api.users.setTrustedLender, {
        targetUserId: drillId as unknown as Id<"users">,
        trusted: true,
      }),
    ).rejects.toThrow(/Expected ID for table "users"/);
  });

  test("a signed-out caller learns nothing: the answer is the same for a real and a missing id", async () => {
    const { t, bob, drillId, goneLoanId, goneToolId } = await withGoneIds();
    const realLoanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    for (const action of LOAN_ACTIONS) {
      const real = await expectCode(
        t.mutation(api.loans[action], { loanId: realLoanId }),
        "UNAUTHENTICATED",
      );
      const missing = await expectCode(
        t.mutation(api.loans[action], { loanId: goneLoanId }),
        "UNAUTHENTICATED",
      );
      expect(real).toEqual(missing);
    }
    expect(
      await expectCode(
        t.mutation(api.tools.remove, { toolId: drillId }),
        "UNAUTHENTICATED",
      ),
    ).toEqual(
      await expectCode(
        t.mutation(api.tools.remove, { toolId: goneToolId }),
        "UNAUTHENTICATED",
      ),
    );
  });

  test("for tools, FORBIDDEN vs NOT_FOUND tells a signed-in user nothing they cannot already list", async () => {
    const { carol, drillId, goneToolId } = await withGoneIds();

    // Carol gets a different answer for a real tool than for a missing one...
    await expectCode(
      carol.as.mutation(api.tools.remove, { toolId: drillId }),
      "FORBIDDEN",
    );
    await expectCode(
      carol.as.mutation(api.tools.remove, { toolId: goneToolId }),
      "NOT_FOUND",
    );
    // ...but every signed-in user is shown every tool, with its id, on the
    // board. Existence of a tool is not a secret from them.
    const board = await carol.as.query(api.tools.list, {});
    expect(board.map((tool) => tool._id)).toEqual([drillId]);
  });
});

// ---------------------------------------------------------------------------
// 6. Nothing a client can call changes a role
// ---------------------------------------------------------------------------

describe("6. roles can only be changed with deploy access", () => {
  type Registered = { isPublic?: boolean; isInternal?: boolean };
  const modules = import.meta.glob<Record<string, Registered>>(
    ["./*.ts", "!./*.*.ts"],
    { eager: true },
  );
  const registered = Object.entries(modules).flatMap(([file, exports]) =>
    Object.entries(exports)
      .filter(([, value]) => value?.isPublic || value?.isInternal)
      .map(([name, value]) => ({
        path: `${file.slice(2, -3)}.${name}`,
        isPublic: value.isPublic === true,
      })),
  );

  test("users.setRole is registered as internal, so it is not part of the client API", () => {
    expect(registered).toContainEqual({ path: "users.setRole", isPublic: false });

    // The generated client API agrees: the name does not exist on it. (On a
    // real deployment, calling the path anyway answers "Could not find public
    // function"; the in-memory test backend does not model that, which is why
    // makeAdmin can reach it through `internal`.)
    // @ts-expect-error setRole is only on `internal`, never on `api`.
    void api.users.setRole;
    void internal.users.setRole;
  });

  test("this is the complete list of functions a client can call", () => {
    // A new public function has to be added here by hand, which is the moment
    // to ask what it writes. None of these has a role argument.
    expect(
      registered
        .filter((fn) => fn.isPublic)
        .map((fn) => fn.path)
        .sort(),
    ).toEqual([
      // Admin only (adminQuery): recent automation failures, no personal data.
      "automationEvents.recentProblems",
      "loans.approve",
      "loans.cancel",
      "loans.decline",
      "loans.incoming",
      "loans.listAll",
      "loans.markRequestsSeen",
      "loans.markReturned",
      "loans.myRequests",
      "loans.navCounts",
      "loans.request",
      "tools.create",
      "tools.list",
      "tools.listPublic",
      "tools.myListings",
      "tools.remove",
      "tools.update",
      "users.listForAdmin",
      "users.me",
      "users.setTrustedLender",
      "users.store",
    ]);
  });

  test("the only code that writes a role is users.store (always 'user') and users.setRole", () => {
    const sources = import.meta.glob<string>(["./*.ts", "!./*.*.ts"], {
      query: "?raw",
      import: "default",
      eager: true,
    });
    // Every write to the users table, as "file: arguments of the call".
    const userWrites = Object.entries(sources).flatMap(([file, source]) =>
      [...source.matchAll(/\.(insert|patch|replace)\(\s*"users",[^;]*;/g)].map(
        (match) => `${file}: ${match[0].replace(/\s+/g, " ")}`,
      ),
    );

    expect(userWrites.filter((write) => /\brole\b/.test(write))).toEqual([
      // store: a new user is always created as "user".
      './users.ts: .insert("users", { tokenIdentifier: identity.tokenIdentifier, name, email, role: "user", trustedLender: false, });',
      // setRole: the internal mutation.
      './users.ts: .patch("users", target._id, { role: args.role });',
    ]);
    // And nothing replaces a whole users row, which could carry a role along.
    expect(userWrites.filter((write) => write.includes(".replace("))).toEqual([]);
  });

  test("an admin cannot slip a role into setTrustedLender", async () => {
    const t = setup();
    const { bob, dana } = await seedWorld(t);
    const forged = { targetUserId: bob.userId, trusted: true, role: "admin" };

    await expect(
      dana.as.mutation(api.users.setTrustedLender, forged),
    ).rejects.toThrow(/role/);

    expect(await bob.as.query(api.users.me, {})).toMatchObject({
      role: "user",
      trustedLender: false,
    });
  });
});

// ---------------------------------------------------------------------------
// 7. An admin who is demoted
// ---------------------------------------------------------------------------

describe("7. demotion takes effect on the very next call", () => {
  test("the same session is FORBIDDEN from every admin power straight away", async () => {
    const t = setup();
    const { bob, dana, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    // While she is an admin, these work.
    await dana.as.query(api.loans.listAll, {});
    await dana.as.query(api.users.listForAdmin, {});

    await t.mutation(internal.users.setRole, {
      userId: dana.userId,
      role: "user",
    });

    // `dana.as` is the same signed-in client as before: no new sign-in, no
    // new token. The role is read from the database on each call, so there is
    // nothing cached in the session to outlive the demotion.
    await expectCode(dana.as.query(api.loans.listAll, {}), "FORBIDDEN");
    await expectCode(dana.as.query(api.users.listForAdmin, {}), "FORBIDDEN");
    await expectCode(
      dana.as.mutation(api.users.setTrustedLender, {
        targetUserId: bob.userId,
        trusted: true,
      }),
      "FORBIDDEN",
    );
    await expectCode(
      dana.as.mutation(api.tools.remove, { toolId: drillId }),
      "FORBIDDEN",
    );

    // Nothing she tried went through.
    expect(await allTools(t)).toHaveLength(1);
    expect(await statusOf(t, loanId)).toBe("requested");
    expect((await bob.as.query(api.users.me, {})).trustedLender).toBe(false);
    // She is still a normal user and can use the app as one.
    expect((await dana.as.query(api.users.me, {})).role).toBe("user");
  });

  test("calling users.store again does not bring the role back", async () => {
    const t = setup();
    const { dana } = await seedWorld(t);
    await t.mutation(internal.users.setRole, {
      userId: dana.userId,
      role: "user",
    });

    await dana.as.mutation(api.users.store, {});

    await expectCode(dana.as.query(api.loans.listAll, {}), "FORBIDDEN");
  });

  test("promotion is just as immediate", async () => {
    const t = setup();
    const { bob } = await seedWorld(t);
    await expectCode(bob.as.query(api.loans.listAll, {}), "FORBIDDEN");

    await makeAdmin(t, bob.userId);

    expect(await bob.as.query(api.loans.listAll, {})).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 8. The email on the identity changes
// ---------------------------------------------------------------------------

describe("8. the stored email follows the identity at the next users.store", () => {
  const sameUser = { issuer: "https://clerk.test", subject: "user_789" };
  const emailOf = (t: T, userId: Id<"users">) =>
    t.run(async (ctx) => (await ctx.db.get("users", userId))?.email);

  test("a new verified address replaces the old one", async () => {
    const t = setup();
    const before = t.withIdentity({
      ...sameUser,
      name: "Ada",
      email: "ada@old.example",
      emailVerified: true,
    });
    const userId = await before.mutation(api.users.store, {});

    const after = t.withIdentity({
      ...sameUser,
      name: "Ada",
      email: "ada@new.example",
      emailVerified: true,
    });
    expect(await after.mutation(api.users.store, {})).toBe(userId);

    expect(await emailOf(t, userId)).toBe("ada@new.example");
    expect(await t.run((ctx) => ctx.db.query("users").collect())).toHaveLength(1);
  });

  test("a new address that is NOT verified removes the old one instead of keeping it", async () => {
    const t = setup();
    const before = t.withIdentity({
      ...sameUser,
      name: "Ada",
      email: "ada@old.example",
      emailVerified: true,
    });
    const userId = await before.mutation(api.users.store, {});

    const after = t.withIdentity({
      ...sameUser,
      name: "Ada",
      email: "ada@new.example",
      emailVerified: false,
    });
    await after.mutation(api.users.store, {});

    // Neither address is on file: the old one is no longer the account's,
    // and the new one is not proven to be.
    const row = await t.run((ctx) => ctx.db.get("users", userId));
    expect(row).not.toHaveProperty("email");
    expect(await after.query(api.users.me, {})).not.toHaveProperty("email");
  });

  test("an email claim that disappears from the token removes the stored one", async () => {
    const t = setup();
    const before = t.withIdentity({
      ...sameUser,
      name: "Ada",
      email: "ada@old.example",
      emailVerified: true,
    });
    const userId = await before.mutation(api.users.store, {});

    await t
      .withIdentity({ ...sameUser, name: "Ada", emailVerified: true })
      .mutation(api.users.store, {});

    const row = await t.run((ctx) => ctx.db.get("users", userId));
    expect(row).not.toBeNull();
    expect(row).not.toHaveProperty("email");
  });

  test("until users.store runs again, the old address stays (the token is only read there)", async () => {
    const t = setup();
    const before = t.withIdentity({
      ...sameUser,
      name: "Ada",
      email: "ada@old.example",
      emailVerified: true,
    });
    const userId = await before.mutation(api.users.store, {});

    const after = t.withIdentity({
      ...sameUser,
      name: "Ada",
      email: "ada@new.example",
      emailVerified: true,
    });
    await after.query(api.users.me, {});

    expect(await emailOf(t, userId)).toBe("ada@old.example");
  });
});

// ---------------------------------------------------------------------------
// 9 - 11. Time edges
// ---------------------------------------------------------------------------

describe("9. overdue starts when the end date is over in every time zone, to the minute", () => {
  /** Bob has Alice's drill, approved for June 16-17. */
  async function drillOut() {
    const t = setup();
    const world = await seedWorld(t);
    const loanId = await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(16, 17),
    });
    await world.alice.as.mutation(api.loans.approve, { loanId });
    return { t, ...world, loanId };
  }
  const laterDays = june(25, 26);

  test("on its end date, at any hour, the loan is not overdue", async () => {
    const { carol, dana, drillId } = await drillOut();

    at(17, 0, 1);
    await carol.as.mutation(api.loans.request, { toolId: drillId, ...laterDays });
    at(17, 23, 59);
    await dana.as.mutation(api.loans.request, { toolId: drillId, ...laterDays });
  });

  test("the next day it is not overdue while the end date lasts anywhere (until 12:00 UTC), then it is", async () => {
    const { carol, dana, drillId } = await drillOut();

    // June 18, 11:59 UTC: still June 17 in UTC-12.
    at(18, 11, 59);
    await carol.as.mutation(api.loans.request, { toolId: drillId, ...laterDays });

    // One minute later June 17 is over everywhere. Overdue: nothing new.
    at(18, 12, 0);
    const error = await expectCode(
      dana.as.mutation(api.loans.request, { toolId: drillId, ...laterDays }),
      "CONFLICT",
    );
    expect(error.message).toMatch(/not been returned/);
  });
});

describe("10. a request starting today, made around midnight UTC", () => {
  test("23:59 UTC: the UTC date is accepted as the start", async () => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);
    at(15, 23, 59);

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(15, 16) });
    expect(await allLoans(t)).toHaveLength(1);
  });

  test("00:01 UTC: the new UTC date is accepted, and so is the date that just ended in UTC", async () => {
    const t = setup();
    const { bob, carol, drillId } = await seedWorld(t);
    at(16, 0, 1);

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(16, 17) });
    // For anyone west of Greenwich it is still the 15th.
    await carol.as.mutation(api.loans.request, { toolId: drillId, ...june(15, 16) });
    expect(await allLoans(t)).toHaveLength(2);
  });
});

describe("11. 'today' depends on where you are; 'past' means past everywhere", () => {
  test("at one instant, today in the far-ahead and the far-behind time zone are both accepted", async () => {
    // June 15, 11:00 UTC is June 16, 01:00 in UTC+14 and June 14, 23:00 in
    // UTC-12. (Set before the backend exists: its clock never runs backwards.)
    at(15, 11);
    const t = setup();
    const { bob, carol, dana, drillId } = await seedWorld(t);

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(16, 16) });
    await carol.as.mutation(api.loans.request, { toolId: drillId, ...june(14, 14) });
    expect(await allLoans(t)).toHaveLength(2);

    // June 13 is over in every time zone.
    const error = await expectCode(
      dana.as.mutation(api.loans.request, { toolId: drillId, ...june(13, 14) }),
      "INVALID_INPUT",
    );
    expect(error.message).toMatch(/in the past/);
    expect(await allLoans(t)).toHaveLength(2);
  });

  test("a date stops being accepted the minute it has ended everywhere", async () => {
    at(15, 11, 59); // 23:59 on the 14th in UTC-12
    const t = setup();
    const { bob, carol, drillId } = await seedWorld(t);
    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(14, 15) });

    at(15, 12, 0); // midnight there: the 14th is over
    await expectCode(
      carol.as.mutation(api.loans.request, { toolId: drillId, ...june(14, 15) }),
      "INVALID_INPUT",
    );
  });
});

// ---------------------------------------------------------------------------
// 12 - 14. Two things at once
//
// The in-memory backend runs top-level mutations one after another, in the
// order they were called, which is also what the real backend guarantees the
// RESULT looks like: Convex mutations are serializable transactions. If two
// that touch the same loan overlap, the one that commits second is re-run
// from the start against the first one's result. So "at the same time" always
// reduces to "in one order or the other", and these tests pin down both
// orders, then send the calls together to show nothing else can come out.
// ---------------------------------------------------------------------------

describe("12. two answers to the same pending request", () => {
  async function pending(dates = june(20, 22)) {
    const t = setup();
    const world = await seedWorld(t);
    const loanId = await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...dates,
    });
    const act = {
      approve: () => world.alice.as.mutation(api.loans.approve, { loanId }),
      decline: () => world.alice.as.mutation(api.loans.decline, { loanId }),
      cancel: () => world.bob.as.mutation(api.loans.cancel, { loanId }),
    };
    return { t, ...world, loanId, act };
  }

  test("cancel lands first: the approval gets INVALID_STATE and the loan stays cancelled", async () => {
    const { t, loanId, act } = await pending();

    await act.cancel();
    await expectCode(act.approve(), "INVALID_STATE");

    expect(await statusOf(t, loanId)).toBe("cancelled");
  });

  test("approve lands first, loan already starting today: the cancel is refused and the loan stays approved", async () => {
    const { t, loanId, act } = await pending(june(15, 16));

    await act.approve();
    await expectCode(act.cancel(), "CONFLICT");

    expect(await statusOf(t, loanId)).toBe("approved");
  });

  test("approve lands first, loan still in the future: the cancel calls the new booking off, by design", async () => {
    // Since approved -> cancelled exists (before the start date), this order
    // no longer ends in INVALID_STATE: the borrower wanted out, and backing
    // out of an approved booking is allowed. What matters is the end state.
    const { t, carol, drillId, loanId, act } = await pending();

    await act.approve();
    await act.cancel();

    expect(await statusOf(t, loanId)).toBe("cancelled");
    // The days are not left blocked by the short-lived approval.
    await carol.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });
  });

  test.each([
    ["approve", "cancel"],
    ["cancel", "approve"],
  ] as const)(
    "%s and %s sent together: the loan always ends cancelled, never approved against the borrower's wish",
    async (first, second) => {
      const { t, loanId, act } = await pending();

      const results = await Promise.allSettled([act[first](), act[second]()]);

      const byAction = { [first]: outcome(results[0]), [second]: outcome(results[1]) };
      expect(byAction.cancel).toBe("ok");
      expect(["ok", "INVALID_STATE"]).toContain(byAction.approve);
      expect(await statusOf(t, loanId)).toBe("cancelled");
    },
  );

  test.each([
    ["approve", "decline"],
    ["decline", "approve"],
    ["decline", "cancel"],
    ["cancel", "decline"],
  ] as const)(
    "%s and %s sent together: exactly one wins, the other gets INVALID_STATE",
    async (first, second) => {
      const { t, loanId, act } = await pending();

      const results = await Promise.allSettled([act[first](), act[second]()]);

      expect(results.map(outcome)).toEqual(["ok", "INVALID_STATE"]);
      const won = { approve: "approved", decline: "declined", cancel: "cancelled" };
      expect(await statusOf(t, loanId)).toBe(won[first]);
    },
  );

  test("the same answer twice (a double click): the second gets INVALID_STATE", async () => {
    for (const action of ["approve", "decline", "cancel"] as const) {
      const { act } = await pending(june(15, 16));

      const results = await Promise.allSettled([act[action](), act[action]()]);

      // (A second cancel of an approved loan that starts today would be
      // CONFLICT; here the first call already closed or approved it.)
      expect(outcome(results[0])).toBe("ok");
      expect(outcome(results[1])).toBe("INVALID_STATE");
    }
  });
});

describe("13. two approvals for overlapping requests, sent together", () => {
  test("exactly one is approved; the other gets CONFLICT and stays pending", async () => {
    const t = setup();
    const { alice, bob, carol, drillId } = await seedWorld(t);
    const bobs = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });
    const carols = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(22, 24), // shares only June 22 with Bob's
    });

    const results = await Promise.allSettled([
      alice.as.mutation(api.loans.approve, { loanId: bobs }),
      alice.as.mutation(api.loans.approve, { loanId: carols }),
    ]);

    expect(results.map(outcome).sort()).toEqual(["CONFLICT", "ok"]);
    expect([await statusOf(t, bobs), await statusOf(t, carols)].sort()).toEqual([
      "approved",
      "requested",
    ]);
  });

  test("the same request asked for twice at once: one loan, the other gets CONFLICT", async () => {
    const t = setup();
    const { bob, drillId } = await seedWorld(t);
    const ask = () =>
      bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    const results = await Promise.allSettled([ask(), ask()]);

    expect(results.map(outcome)).toEqual(["ok", "CONFLICT"]);
    expect(await allLoans(t)).toHaveLength(1);
  });
});

describe("14. a tool is removed while a request for it is on its way", () => {
  /** Every loan in the database points at a tool that exists. */
  async function expectNoOrphanLoans(t: T) {
    const orphans = await t.run(async (ctx) => {
      const loans = await ctx.db.query("loans").collect();
      const open = loans.filter(
        (loan) => loan.status === "requested" || loan.status === "approved",
      );
      const missing = [];
      for (const loan of open) {
        if ((await ctx.db.get("tools", loan.toolId)) === null) missing.push(loan);
      }
      return missing;
    });
    expect(orphans).toEqual([]);
  }

  test("removal lands first: the request gets NOT_FOUND and no loan is created", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);

    await alice.as.mutation(api.tools.remove, { toolId: drillId });
    const error = await expectCode(
      bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) }),
      "NOT_FOUND",
    );

    expect(error.message).toBe("Tool not found.");
    expect(await allLoans(t)).toEqual([]);
  });

  test("request lands first: the owner's removal is refused, so the request is not orphaned", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);

    await bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });
    await expectCode(
      alice.as.mutation(api.tools.remove, { toolId: drillId }),
      "CONFLICT",
    );

    expect(await allTools(t)).toHaveLength(1);
    await expectNoOrphanLoans(t);
  });

  test.each([
    ["removal first", true],
    ["request first", false],
  ])("sent together (%s): either way no open loan is left without its tool", async (_label, removeFirst) => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const remove = () => alice.as.mutation(api.tools.remove, { toolId: drillId });
    const request = () =>
      bob.as.mutation(api.loans.request, { toolId: drillId, ...june(20, 22) });

    const results = await Promise.allSettled(
      removeFirst ? [remove(), request()] : [request(), remove()],
    );

    expect(results.map(outcome)).toEqual(
      removeFirst ? ["ok", "NOT_FOUND"] : ["ok", "CONFLICT"],
    );
    await expectNoOrphanLoans(t);
  });

  test("an admin's removal landing after the request cancels it rather than orphaning it", async () => {
    const t = setup();
    const { bob, dana, drillId } = await seedWorld(t);
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(20, 22),
    });

    await dana.as.mutation(api.tools.remove, { toolId: drillId });

    expect(await statusOf(t, loanId)).toBe("cancelled");
    await expectNoOrphanLoans(t);
  });
});
