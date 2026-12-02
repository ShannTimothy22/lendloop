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

describe("users.store reads name and email from the token claims", () => {
  // One Clerk user, as seen through session tokens carrying different claims.
  const sameUser = { issuer: "https://clerk.test", subject: "user_123" };

  test("a token without name/email claims still registers, as Neighbor", async () => {
    const t = setup();
    const bare = t.withIdentity(sameUser);

    await bare.mutation(api.users.store, {});

    const me = await bare.query(api.users.me, {});
    expect(me.name).toBe("Neighbor");
    expect(me).not.toHaveProperty("email");
  });

  test("null or blank claims are treated as missing, not stored", async () => {
    const t = setup();
    // Clerk renders a shortcode whose value is missing as JSON null.
    const nullClaims = t.withIdentity({
      ...sameUser,
      name: null as unknown as string,
      email: null as unknown as string,
      emailVerified: true,
    });

    await nullClaims.mutation(api.users.store, {});

    const me = await nullClaims.query(api.users.me, {});
    expect(me.name).toBe("Neighbor");
    expect(me).not.toHaveProperty("email");

    const blank = t.withIdentity({
      ...sameUser,
      name: "   ",
      email: "",
      emailVerified: true,
    });
    await blank.mutation(api.users.store, {});
    expect((await blank.query(api.users.me, {})).name).toBe("Neighbor");
  });

  test("once the claims are present, the next store call fills them in", async () => {
    const t = setup();
    const before = t.withIdentity(sameUser);
    const userId = await before.mutation(api.users.store, {});

    const after = t.withIdentity({
      ...sameUser,
      name: "  Ada Lovelace  ",
      email: "ada@example.com",
      emailVerified: true,
    });
    expect(await after.mutation(api.users.store, {})).toBe(userId);

    expect(await after.query(api.users.me, {})).toMatchObject({
      _id: userId,
      name: "Ada Lovelace",
      email: "ada@example.com",
      role: "user",
    });
  });

  test("a name or email passed as an argument is rejected", async () => {
    const t = setup();
    const mallory = t.withIdentity(sameUser);

    const forged = { name: "Admin", email: "victim@example.com" };

    await expect(
      // @ts-expect-error store takes no arguments; the type system agrees.
      mallory.mutation(api.users.store, forged),
    ).rejects.toThrow(/name|email/);

    const users = await t.run((ctx) => ctx.db.query("users").collect());
    expect(users).toHaveLength(0);
  });
});

describe("users.store keeps the email only when Clerk says it is verified", () => {
  const sameUser = { issuer: "https://clerk.test", subject: "user_456" };
  const ada = { ...sameUser, name: "Ada", email: "ada@example.com" };

  test("email_verified: true stores the email", async () => {
    const t = setup();
    const verified = t.withIdentity({ ...ada, emailVerified: true });

    await verified.mutation(api.users.store, {});

    expect((await verified.query(api.users.me, {})).email).toBe(
      "ada@example.com",
    );
  });

  test("email_verified: false registers the user without an email", async () => {
    const t = setup();
    const unverified = t.withIdentity({ ...ada, emailVerified: false });

    await unverified.mutation(api.users.store, {});

    const me = await unverified.query(api.users.me, {});
    expect(me.name).toBe("Ada");
    expect(me).not.toHaveProperty("email");
  });

  test("a missing email_verified claim counts as unverified", async () => {
    const t = setup();
    // What the token looks like if the claim is not configured in Clerk.
    const noClaim = t.withIdentity(ada);

    await noClaim.mutation(api.users.store, {});

    expect(await noClaim.query(api.users.me, {})).not.toHaveProperty("email");
  });

  test("only the boolean true counts, not a truthy value", async () => {
    const t = setup();
    const stringly = t.withIdentity({
      ...ada,
      emailVerified: "true" as unknown as boolean,
    });

    await stringly.mutation(api.users.store, {});

    expect(await stringly.query(api.users.me, {})).not.toHaveProperty("email");
  });

  test("an email on file is removed once it is no longer verified", async () => {
    const t = setup();
    const verified = t.withIdentity({ ...ada, emailVerified: true });
    const userId = await verified.mutation(api.users.store, {});

    const unverified = t.withIdentity({ ...ada, emailVerified: false });
    expect(await unverified.mutation(api.users.store, {})).toBe(userId);

    const row = await t.run((ctx) => ctx.db.get("users", userId));
    expect(row).not.toBeNull();
    expect(row).not.toHaveProperty("email");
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

describe("users.listForAdmin", () => {
  test("is FORBIDDEN for regular users and requires sign-in", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");

    await expectCode(alice.query(api.users.listForAdmin, {}), "FORBIDDEN");
    await expectCode(t.query(api.users.listForAdmin, {}), "UNAUTHENTICATED");
  });

  test("gives an admin names, badges and tool counts, but no emails", async () => {
    const t = setup();
    const { as: admin, userId: adminId } = await signIn(t, "Admin");
    const { as: alice, userId: aliceId } = await signIn(t, "Alice");
    await makeAdmin(t, adminId);
    await alice.mutation(api.tools.create, {
      name: "Drill",
      category: "power_tools",
      condition: "good",
      description: "",
    });

    const people = await admin.query(api.users.listForAdmin, {});

    expect(people).toHaveLength(2);
    expect(people.find((person) => person._id === aliceId)).toEqual({
      _id: aliceId,
      name: "Alice",
      role: "user",
      trustedLender: false,
      toolCount: 1,
    });
    const wire = JSON.stringify(people);
    expect(wire).not.toContain("@");
    expect(wire).not.toMatch(/email|tokenIdentifier/i);
    expect(wire).not.toContain("clerk|");
  });
});
