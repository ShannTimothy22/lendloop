import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Exported so function argument and return validators reuse the exact same
// unions as the schema. A value that is not in the list is rejected by Convex
// before any handler code runs.
export const roleValidator = v.union(v.literal("user"), v.literal("admin"));

export const toolCategoryValidator = v.union(
  v.literal("power_tools"),
  v.literal("garden"),
  v.literal("kitchen"),
  v.literal("camping"),
  v.literal("cleaning"),
  v.literal("other"),
);

export const toolConditionValidator = v.union(
  v.literal("new"),
  v.literal("good"),
  v.literal("fair"),
  v.literal("worn"),
);

export default defineSchema({
  users: defineTable({
    // `iss` + `sub` of the Clerk JWT. This is the only link between a signed-in
    // caller and a row here, and it is always read from ctx.auth, never from
    // function arguments.
    tokenIdentifier: v.string(),
    name: v.string(),
    // Present only when Clerk reported the address as verified (see
    // users.store). Absent means "do not send this user anything".
    email: v.optional(v.string()),
    // Authorization data lives server-side only. No public function accepts
    // `role` or `trustedLender` for the caller's own row.
    role: roleValidator,
    trustedLender: v.boolean(),
  }).index("by_token", ["tokenIdentifier"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: toolCategoryValidator,
    condition: toolConditionValidator,
    description: v.string(),
  }).index("by_category", ["category"]),

  // loans and automationEvents are added together with their features.
  //
  // TODO(n8n-step): automationEvents needs a status that includes "skipped"
  // plus a machine-readable reason, starting with "NO_VERIFIED_EMAIL" for a
  // recipient whose users row has no email. A notification that cannot be
  // delivered is recorded as skipped, never silently dropped, so it shows up
  // in the loan's automation activity and to admins.
});
