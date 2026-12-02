/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ErrorCode } from "./functions";
import schema from "./schema";

// The modules the in-memory backend can run: everything Convex would deploy.
// Files with more than one dot in their name (this one, *.test.ts) are not
// deployed by Convex, so the second pattern excludes them here too.
const modules = import.meta.glob(["./**/*.*s", "!./**/*.*.*s"]);

/** A fresh in-memory Convex backend running the real schema and functions. */
export function setup() {
  return convexTest(schema, modules);
}

type TestBackend = ReturnType<typeof setup>;

/**
 * Signs a user in the same way the app does: with an identity, then
 * users.store. Returns a client bound to that identity and the new user id.
 */
export async function signIn(t: TestBackend, name: string) {
  const as = t.withIdentity({
    name,
    subject: `clerk|${name}`,
    email: `${name.toLowerCase()}@example.com`,
    emailVerified: true,
  });
  const userId: Id<"users"> = await as.mutation(api.users.store, {});
  return { as, userId };
}

/** Promotes a user the only way the app allows: the internal mutation. */
export async function makeAdmin(t: TestBackend, userId: Id<"users">) {
  await t.mutation(internal.users.setRole, { userId, role: "admin" });
}

/** 2026-06-15 12:00 UTC. At this moment the 14th is over everywhere on Earth. */
export const FIXED_NOW = Date.UTC(2026, 5, 15, 12);

/**
 * Pins the server clock for every test in the file, so rules such as "the
 * start date cannot be in the past" give the same answer on any day.
 */
export function pinClock() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

/** Moves the pinned clock to noon UTC on the given day of June 2026. */
export function onJune(day: number) {
  vi.setSystemTime(Date.UTC(2026, 5, day, 12));
}

/** An inclusive date range in June 2026, e.g. june(20, 22). */
export function june(start: number, end: number) {
  const day = (n: number) => `2026-06-${String(n).padStart(2, "0")}`;
  return { startDate: day(start), endDate: day(end) };
}

/**
 * A small neighborhood used by the loan tests: Alice owns a drill, Bob wants
 * to borrow it, Carol is an uninvolved neighbor and Dana is an admin.
 */
export async function seedWorld(t: TestBackend) {
  const alice = await signIn(t, "Alice");
  const bob = await signIn(t, "Bob");
  const carol = await signIn(t, "Carol");
  const dana = await signIn(t, "Dana");
  await makeAdmin(t, dana.userId);
  const drillId = await alice.as.mutation(api.tools.create, {
    name: "Drill",
    category: "power_tools",
    condition: "good",
    description: "18V cordless",
  });
  return { alice, bob, carol, dana, drillId };
}

/** Asserts a call is rejected with our ConvexError carrying this code. */
export async function expectCode(promise: Promise<unknown>, code: ErrorCode) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `expected ${code}, but the call succeeded`).not.toBeNull();
  expect(error).toBeInstanceOf(ConvexError);
  const data = (error as ConvexError<{ code: ErrorCode; message: string }>)
    .data;
  expect(data.code).toBe(code);
  // Returned so a test can also check the message shown to the user.
  return data;
}
