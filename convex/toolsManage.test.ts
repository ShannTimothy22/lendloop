import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  expectCode,
  june,
  onJune,
  pinClock,
  seedWorld,
  setup,
} from "./test.setup";

pinClock();

type T = ReturnType<typeof setup>;
const toolRow = (t: T, toolId: Id<"tools">) =>
  t.run((ctx) => ctx.db.get("tools", toolId));
const loanStatus = (t: T, loanId: Id<"loans">) =>
  t.run(async (ctx) => (await ctx.db.get("loans", loanId))?.status);

const edited = {
  name: "Hammer drill",
  category: "power_tools",
  condition: "fair",
  description: "Now with a chipped chuck",
} as const;

describe("tools.update", () => {
  test("the owner can edit their listing", async () => {
    const t = setup();
    const { alice, drillId } = await seedWorld(t);

    await alice.as.mutation(api.tools.update, { toolId: drillId, ...edited });

    expect(await toolRow(t, drillId)).toMatchObject({
      ...edited,
      ownerId: alice.userId,
    });
  });

  test("nobody else can: not another user, and not an admin", async () => {
    const t = setup();
    const { bob, dana, drillId } = await seedWorld(t);

    for (const notOwner of [bob, dana]) {
      await expectCode(
        notOwner.as.mutation(api.tools.update, { toolId: drillId, ...edited }),
        "FORBIDDEN",
      );
    }
    await expectCode(
      t.mutation(api.tools.update, { toolId: drillId, ...edited }),
      "UNAUTHENTICATED",
    );
    expect((await toolRow(t, drillId))?.name).toBe("Drill");
  });

  test("the owner cannot hand the listing to someone else", async () => {
    const t = setup();
    const { alice, bob, drillId } = await seedWorld(t);
    const forged = { toolId: drillId, ...edited, ownerId: bob.userId };

    // Extra properties compile on a variable; the server validator rejects.
    await expect(
      alice.as.mutation(api.tools.update, forged),
    ).rejects.toThrow(/ownerId/);

    expect((await toolRow(t, drillId))?.ownerId).toBe(alice.userId);
  });

  test("applies the same trimming and limits as create", async () => {
    const t = setup();
    const { alice, drillId } = await seedWorld(t);

    await alice.as.mutation(api.tools.update, {
      toolId: drillId,
      ...edited,
      name: "  Hammer drill  ",
    });
    expect((await toolRow(t, drillId))?.name).toBe("Hammer drill");

    await expectCode(
      alice.as.mutation(api.tools.update, {
        toolId: drillId,
        ...edited,
        name: "x".repeat(81),
      }),
      "INVALID_INPUT",
    );
    await expectCode(
      alice.as.mutation(api.tools.update, {
        toolId: drillId,
        ...edited,
        description: "x".repeat(501),
      }),
      "INVALID_INPUT",
    );
  });

  test("a removed tool reports NOT_FOUND", async () => {
    const t = setup();
    const { alice, drillId } = await seedWorld(t);
    await alice.as.mutation(api.tools.remove, { toolId: drillId });

    await expectCode(
      alice.as.mutation(api.tools.update, { toolId: drillId, ...edited }),
      "NOT_FOUND",
    );
  });
});

describe("tools.remove while the tool has loans", () => {
  async function withRequest() {
    const t = setup();
    const world = await seedWorld(t);
    const loanId = await world.bob.as.mutation(api.loans.request, {
      toolId: world.drillId,
      ...june(20, 22),
    });
    return { t, ...world, loanId };
  }

  test("the owner is refused while a request is pending", async () => {
    const { t, alice, drillId, loanId } = await withRequest();

    await expectCode(
      alice.as.mutation(api.tools.remove, { toolId: drillId }),
      "CONFLICT",
    );

    expect(await toolRow(t, drillId)).not.toBeNull();
    expect(await loanStatus(t, loanId)).toBe("requested");
  });

  test("the owner is refused while a loan is approved", async () => {
    const { t, alice, drillId, loanId } = await withRequest();
    await alice.as.mutation(api.loans.approve, { loanId });

    await expectCode(
      alice.as.mutation(api.tools.remove, { toolId: drillId }),
      "CONFLICT",
    );
    expect(await toolRow(t, drillId)).not.toBeNull();
  });

  test.each(["decline", "cancel"] as const)(
    "the owner can remove once the request is closed (%s)",
    async (action) => {
      const { t, alice, bob, drillId, loanId } = await withRequest();
      const actor = action === "cancel" ? bob : alice;
      await actor.as.mutation(api.loans[action], { loanId });

      await alice.as.mutation(api.tools.remove, { toolId: drillId });

      expect(await toolRow(t, drillId)).toBeNull();
    },
  );

  test("the owner can remove once the tool is returned; the loan is kept", async () => {
    const { t, alice, drillId, loanId } = await withRequest();
    await alice.as.mutation(api.loans.approve, { loanId });
    onJune(20); // a loan can only be returned once it has started
    await alice.as.mutation(api.loans.markReturned, { loanId });

    await alice.as.mutation(api.tools.remove, { toolId: drillId });

    expect(await toolRow(t, drillId)).toBeNull();
    expect(await loanStatus(t, loanId)).toBe("returned");
  });

  test("an admin removing a tool cancels its pending requests", async () => {
    const { t, carol, dana, drillId, loanId } = await withRequest();
    const second = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(25, 26),
    });

    await dana.as.mutation(api.tools.remove, { toolId: drillId });

    expect(await toolRow(t, drillId)).toBeNull();
    expect(await loanStatus(t, loanId)).toBe("cancelled");
    expect(await loanStatus(t, second)).toBe("cancelled");
  });

  test("an admin is refused while a loan is approved, and nothing is cancelled", async () => {
    const { t, alice, carol, dana, drillId, loanId } = await withRequest();
    await alice.as.mutation(api.loans.approve, { loanId });
    const pending = await carol.as.mutation(api.loans.request, {
      toolId: drillId,
      ...june(25, 26),
    });

    await expectCode(
      dana.as.mutation(api.tools.remove, { toolId: drillId }),
      "CONFLICT",
    );

    expect(await toolRow(t, drillId)).not.toBeNull();
    expect(await loanStatus(t, loanId)).toBe("approved");
    // The other neighbor's pending request was not cancelled as a side effect.
    expect(await loanStatus(t, pending)).toBe("requested");
  });
});
