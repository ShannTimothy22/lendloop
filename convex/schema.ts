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

export const loanStatusValidator = v.union(
  v.literal("requested"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("cancelled"),
  v.literal("returned"),
);

/**
 * In what capacity someone acted on a loan. Never an argument of a public
 * function: each mutation works it out from who is calling (see
 * transitionLoan). "admin" only occurs when an admin removes a listing.
 */
export const loanActorValidator = v.union(
  v.literal("borrower"),
  v.literal("owner"),
  v.literal("admin"),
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
    // When this user last opened "My requests" (server clock). The nav badge
    // counts their requests whose status changed after this moment. Written
    // only by loans.markRequestsSeen, for the caller's own row.
    requestsSeenAt: v.optional(v.number()),
  }).index("by_token", ["tokenIdentifier"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: toolCategoryValidator,
    condition: toolConditionValidator,
    description: v.string(),
  })
    .index("by_category", ["category"])
    .index("by_owner", ["ownerId"]),

  loans: defineTable({
    toolId: v.id("tools"),
    // Both parties are fixed when the request is created and never change.
    // borrowerId is the authenticated caller of loans.request; ownerId is
    // copied from the tool at that moment, so every later permission check
    // ("is the caller this loan's owner / borrower?") reads the loan itself
    // and does not depend on the tool still existing.
    borrowerId: v.id("users"),
    ownerId: v.id("users"),
    // Calendar days as "YYYY-MM-DD", both inclusive. Stored as strings because
    // a loan is about days, not instants: there is no time zone to get wrong,
    // and this format sorts and compares correctly as plain text.
    startDate: v.string(),
    endDate: v.string(),
    // Only ever written by transitionLoan in convex/loanStatus.ts.
    status: loanStatusValidator,
    // When the status last changed (server clock), set by transitionLoan.
    // Optional because a loan that is still "requested" has never changed.
    statusChangedAt: v.optional(v.number()),
    // Who cancelled it; present only on a cancelled loan. "cancelled" alone
    // does not say whether the borrower backed out, the owner did, or an
    // admin removed the listing, and the other party is told which. Set by
    // transitionLoan from the caller's relation to the loan.
    cancelledBy: v.optional(loanActorValidator),
  })
    // toolId + status: "the approved loans of this tool" is one index range,
    // which is what the overlap check reads.
    .index("by_tool", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_owner", ["ownerId"])
    .index("by_status", ["status"]),

  // automationEvents is added together with the n8n workflows.
  //
  // TODO(n8n-step): automationEvents needs a status that includes "skipped"
  // plus a machine-readable reason, starting with "NO_VERIFIED_EMAIL" for a
  // recipient whose users row has no email. A notification that cannot be
  // delivered is recorded as skipped, never silently dropped, so it shows up
  // in the loan's automation activity and to admins.
});
