// Audit case 2, "length limits counted sensibly", applied to the one place
// where text is CUT to a limit instead of rejected: the display name that
// users.store copies from the identity (at most 100 UTF-16 units).
//
// An emoji outside the basic plane is two units. Cutting between them leaves
// half a character: a string that is not valid Unicode, shows as "?" in a
// box wherever the name appears, and that a strict store or JSON parser may
// refuse outright.
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import { setup } from "./test.setup";

/** True when the string has no half of a surrogate pair on its own. */
function isWellFormed(text: string): boolean {
  return !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(
    text,
  );
}

async function storedNameFor(name: string) {
  const t = setup();
  const as = t.withIdentity({ subject: "user_long_name", name });
  await as.mutation(api.users.store, {});
  return (await as.query(api.users.me, {})).name;
}

describe("users.store shortens a long name without breaking a character", () => {
  test("an emoji that straddles the limit is dropped whole, not cut in half", async () => {
    // 99 letters, then an emoji occupying units 100 and 101.
    const stored = await storedNameFor("x".repeat(99) + "🔧" + "tail");

    expect(isWellFormed(stored)).toBe(true);
    expect(stored).toBe("x".repeat(99));
  });

  test("an emoji that fits exactly is kept", async () => {
    const stored = await storedNameFor("x".repeat(98) + "🔧" + "tail");

    expect(stored).toBe("x".repeat(98) + "🔧");
    expect(stored).toHaveLength(100);
  });

  test("a long name in a script outside Latin is cut to 100 characters", async () => {
    const stored = await storedNameFor("語".repeat(150));

    expect(stored).toBe("語".repeat(100));
  });

  test("a name of only emoji keeps as many whole emoji as fit", async () => {
    const stored = await storedNameFor("🔧".repeat(80));

    expect(isWellFormed(stored)).toBe(true);
    expect(stored).toBe("🔧".repeat(50));
  });

  test("the cut does not leave a trailing space", async () => {
    const stored = await storedNameFor("x".repeat(99) + " " + "Lovelace");

    expect(stored).toBe("x".repeat(99));
  });

  test("names within the limit are untouched", async () => {
    expect(await storedNameFor("Ada 🔧 Lovelace")).toBe("Ada 🔧 Lovelace");
    expect(await storedNameFor("x".repeat(100))).toBe("x".repeat(100));
  });
});
