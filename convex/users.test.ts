import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { expectCode, makeAdmin, setup, signIn } from "./test.setup";

describe("authentication is required", () => {
  test("unauthenticated calls to userQuery / userMutation functions fail", async () => {
    const t = setup();
    const { as: owner } = await signIn(t, "Owner");
    const toolId = await owner.mutation(api.tools.create, {
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
    });

    // `t` has no identity: this is what an anonymous visitor's client sends.
    await expectCode(t.query(api.users.me, {}), "UNAUTHENTICATED");
    await expectCode(
      t.mutation(api.tools.create, {
        name: "Ladder",
        category: "other",
        condition: "good",
        description: "",
      }),
      "UNAUTHENTICATED",
    );
    await expectCode(
      t.mutation(api.tools.remove, { toolId }),
      "UNAUTHENTICATED",
    );
    await expectCode(t.mutation(api.users.store, {}), "UNAUTHENTICATED");

    // Nothing was written or deleted by the rejected calls.
    const tools = await t.run((ctx) => ctx.db.query("tools").collect());
    expect(tools.map((tool) => tool.name)).toEqual(["Drill"]);
  });

  test("a Clerk identity without a users row gets NOT_REGISTERED, not data", async () => {
    const t = setup();
    const stranger = t.withIdentity({ name: "Stranger" });

    await expectCode(stranger.query(api.users.me, {}), "NOT_REGISTERED");
    await expectCode(
      stranger.mutation(api.tools.create, {
        name: "Ladder",
        category: "other",
        condition: "good",
        description: "",
      }),
      "NOT_REGISTERED",
    );
    // Admin functions fail the same way: there is no row to read a role from.
    await expectCode(
      stranger.mutation(api.users.setTrustedLender, {
        targetUserId: (await signIn(t, "Bob")).userId,
        trusted: true,
      }),
      "NOT_REGISTERED",
    );

    // Once users.store has run, the same identity is let through.
    await stranger.mutation(api.users.store, {});
    expect((await stranger.query(api.users.me, {})).name).toBe("Stranger");
  });
});

describe("users.store", () => {
  test("creates the caller with role 'user' and is idempotent", async () => {
    const t = setup();
    const { as: alice, userId } = await signIn(t, "Alice");

    const me = await alice.query(api.users.me, {});
    expect(me).toEqual({
      _id: userId,
      name: "Alice",
      email: "alice@example.com",
      role: "user",
      trustedLender: false,
    });

    // Signing in again reuses the same row instead of creating a second one.
    expect(await alice.mutation(api.users.store, {})).toBe(userId);
    const users = await t.run((ctx) => ctx.db.query("users").collect());
    expect(users).toHaveLength(1);
  });

  test("passing { role: 'admin' } is rejected and creates nothing", async () => {
    const t = setup();
    const mallory = t.withIdentity({ name: "Mallory" });

    await expect(
      // @ts-expect-error store takes no arguments; the type system agrees.
      mallory.mutation(api.users.store, { role: "admin" }),
    ).rejects.toThrow(/role/);

    const users = await t.run((ctx) => ctx.db.query("users").collect());
    expect(users).toHaveLength(0);
  });

  test("store never changes the role of an existing user", async () => {
    const t = setup();
    const { as: admin, userId } = await signIn(t, "Admin");
    await makeAdmin(t, userId);

    await admin.mutation(api.users.store, {});
    expect((await admin.query(api.users.me, {})).role).toBe("admin");
  });
});

describe("users.setTrustedLender", () => {
  test("a regular user gets FORBIDDEN, even on themselves", async () => {
    const t = setup();
    const { as: alice, userId: aliceId } = await signIn(t, "Alice");
    const { userId: bobId } = await signIn(t, "Bob");

    await expectCode(
      alice.mutation(api.users.setTrustedLender, {
        targetUserId: bobId,
        trusted: true,
      }),
      "FORBIDDEN",
    );
    await expectCode(
      alice.mutation(api.users.setTrustedLender, {
        targetUserId: aliceId,
        trusted: true,
      }),
      "FORBIDDEN",
    );

    const users = await t.run((ctx) => ctx.db.query("users").collect());
    expect(users.every((user) => user.trustedLender === false)).toBe(true);
  });

  test("an admin succeeds", async () => {
    const t = setup();
    const { as: admin, userId: adminId } = await signIn(t, "Admin");
    const { as: bob, userId: bobId } = await signIn(t, "Bob");
    await makeAdmin(t, adminId);

    await admin.mutation(api.users.setTrustedLender, {
      targetUserId: bobId,
      trusted: true,
    });

    expect((await bob.query(api.users.me, {})).trustedLender).toBe(true);
  });
});
