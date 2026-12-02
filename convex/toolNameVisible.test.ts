// Audit cases 1 and 2: "a name that is only spaces" has a cousin that
// String.trim() does not catch. Zero-width and other invisible characters are
// not whitespace, so a name made only of them survives trimming and shows up
// on the board, and on the public page, as a blank entry.
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { expectCode, seedWorld, setup, signIn } from "./test.setup";

const drill = {
  name: "Drill",
  category: "power_tools",
  condition: "good",
  description: "",
} as const;

const INVISIBLE: [string, string][] = [
  ["a zero-width space", "​"],
  ["zero-width joiners and non-joiners", "‌‍‍"],
  ["a word joiner and a soft hyphen", "⁠­"],
  ["text-direction marks", "‎‏‮"],
  ["spaces around a zero-width space", "  ​  "],
  ["a control character", "\u0007"],
];

describe("a tool name must contain something visible", () => {
  test.each(INVISIBLE)("create rejects a name that is only %s", async (_label, name) => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");

    await expectCode(
      alice.mutation(api.tools.create, { ...drill, name }),
      "INVALID_INPUT",
    );
    expect(await t.run((ctx) => ctx.db.query("tools").collect())).toEqual([]);
  });

  test.each(INVISIBLE)("update rejects a name that is only %s", async (_label, name) => {
    const t = setup();
    const { alice, drillId } = await seedWorld(t);

    await expectCode(
      alice.as.mutation(api.tools.update, { toolId: drillId, ...drill, name }),
      "INVALID_INPUT",
    );
    const tool = await t.run((ctx) => ctx.db.get("tools", drillId));
    expect(tool?.name).toBe("Drill");
  });

  test.each([
    ["an emoji built with zero-width joiners", "👨‍👩‍👧‍👦"],
    ["Persian written with a zero-width non-joiner", "می‌خواهم"],
    ["a single letter", "x"],
    ["a single emoji", "🔧"],
    ["a single CJK character", "鋸"],
    ["punctuation only", "?!"],
  ])("invisible characters INSIDE a real name are kept: %s", async (_label, name) => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice");

    const toolId = await alice.mutation(api.tools.create, { ...drill, name });

    const tool = await t.run((ctx) => ctx.db.get("tools", toolId));
    expect(tool?.name).toBe(name);
  });
});
