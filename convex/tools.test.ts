import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { expectCode, makeAdmin, setup, signIn } from "./test.setup";

const drill = {
  name: "Drill",
  category: "power_tools",
  condition: "good",
  description: "18V cordless",
} as const;

describe("tools.create", () => {
  test("sets ownerId to the caller, whatever the input", async () => {
    const t = setup();
    const { as: alice, userId: aliceId } = await signIn(t, "Alice");
    const { userId: bobId } = await signIn(t, "Bob");

    // Alice tries to list a tool in Bob's name: rejected, nothing is written.
    await expect(
      // @ts-expect-error ownerId is not an accepted argument.
      alice.mutation(api.tools.create, { ...drill, ownerId: bobId }),
    ).rejects.toThrow(/ownerId/);
    expect(await t.run((ctx) => ctx.db.query("tools").collect())).toEqual([]);

    // A normal create is owned by whoever is signed in.
    const toolId = await alice.mutation(api.tools.create, drill);
    const tool = await t.run((ctx) => ctx.db.get("tools", toolId));
    expect(tool?.ownerId).toBe(aliceId);
  });

  test("trims input and enforces length limits", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");

    const toolId = await alice.mutation(api.tools.create, {
      ...drill,
      name: "  Drill  ",
      description: "  18V cordless  ",
    });
    const tool = await t.run((ctx) => ctx.db.get("tools", toolId));
    expect(tool).toMatchObject({ name: "Drill", description: "18V cordless" });

    await expectCode(
      alice.mutation(api.tools.create, { ...drill, name: "   " }),
      "INVALID_INPUT",
    );
    await expectCode(
      alice.mutation(api.tools.create, { ...drill, name: "x".repeat(81) }),
      "INVALID_INPUT",
    );
    await expectCode(
      alice.mutation(api.tools.create, {
        ...drill,
        description: "x".repeat(501),
      }),
      "INVALID_INPUT",
    );
    // Exactly at the limits is accepted.
    await alice.mutation(api.tools.create, {
      ...drill,
      name: "x".repeat(80),
      description: "x".repeat(500),
    });
  });
});

describe("tools.remove", () => {
  test("a user cannot remove someone else's tool", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");
    const { as: bob } = await signIn(t, "Bob");
    const toolId = await alice.mutation(api.tools.create, drill);

    await expectCode(bob.mutation(api.tools.remove, { toolId }), "FORBIDDEN");

    expect(await t.run((ctx) => ctx.db.get("tools", toolId))).not.toBeNull();
  });

  test("the owner can remove their own tool", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");
    const toolId = await alice.mutation(api.tools.create, drill);

    await alice.mutation(api.tools.remove, { toolId });

    expect(await t.run((ctx) => ctx.db.get("tools", toolId))).toBeNull();
    // Removing it again reports NOT_FOUND rather than silently succeeding.
    await expectCode(alice.mutation(api.tools.remove, { toolId }), "NOT_FOUND");
  });

  test("an admin can remove anyone's tool", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");
    const { as: admin, userId: adminId } = await signIn(t, "Admin");
    await makeAdmin(t, adminId);
    const toolId = await alice.mutation(api.tools.create, drill);

    await admin.mutation(api.tools.remove, { toolId });

    expect(await t.run((ctx) => ctx.db.get("tools", toolId))).toBeNull();
  });
});

describe("tools.listPublic", () => {
  test("works without auth and returns exactly the keys name and category", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");
    await alice.mutation(api.tools.create, drill);
    await alice.mutation(api.tools.create, {
      name: "Tent",
      category: "camping",
      condition: "fair",
      description: "Sleeps four",
    });

    // `t` has no identity: this is the anonymous landing page.
    const tools = await t.query(api.tools.listPublic, {});

    expect(tools).toHaveLength(2);
    for (const tool of tools) {
      expect(Object.keys(tool).sort()).toEqual(["category", "name"]);
    }
    expect(tools).toEqual(
      expect.arrayContaining([
        { name: "Drill", category: "power_tools" },
        { name: "Tent", category: "camping" },
      ]),
    );
  });
});
