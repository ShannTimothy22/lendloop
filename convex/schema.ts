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

/** What happened to a loan that someone is told about (Convex -> n8n). */
export const notificationTypeValidator = v.union(
  v.literal("request_created"),
  v.literal("request_approved"),
  v.literal("request_declined"),
  v.literal("request_cancelled"),
  v.literal("loan_returned"),
);

/** Everything the automation log can hold. */
export const automationEventTypeValidator = v.union(
  ...notificationTypeValidator.members,
  // The daily reminder to a borrower whose loan is overdue (n8n -> Convex).
  v.literal("overdue_reminder"),
  // A run of one of the n8n workflows failed (reported by the error workflow).
  v.literal("workflow_error"),
);

export const automationStatusValidator = v.union(
  v.literal("sent"),
  v.literal("failed"),
  v.literal("skipped"),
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

  // What the automation did, or failed to do, for a loan: one row per thing
  // that should have happened. Its purpose is that nothing fails silently. A
  // notification that could not be delivered is "failed", one that was
  // deliberately not sent is "skipped", and both say why.
  //
  // It is a log about delivery, not a copy of the message: no names, no
  // emails and no payload are stored here.
  automationEvents: defineTable({
    // Absent on a workflow_error unless the failed run named the notification
    // it was handling (see relatedKey): most failed runs are about no loan.
    loanId: v.optional(v.id("loans")),
    type: automationEventTypeValidator,
    status: automationStatusValidator,
    // Machine-readable, e.g. "NO_VERIFIED_EMAIL", "HTTP_503". Absent on sent.
    reason: v.optional(v.string()),
    // Which party the message was for, as a role, not an identity. It decides
    // who may see the event on the loan (convex/views.ts): an event about a
    // message to the borrower is the borrower's to see. Absent on a
    // workflow_error, which is nobody's in particular.
    recipient: v.optional(
      v.union(v.literal("owner"), v.literal("borrower")),
    ),
    // Only on a workflow_error: which workflow, node and execution, so an
    // admin can find the run in n8n. Built by the server from validated
    // labels; never an error message, which could quote personal data.
    detail: v.optional(v.string()),
    // Only on a workflow_error whose run was handling one notification: that
    // notification's idempotencyKey. It answers "did this get delivered after
    // all?" by looking that row up. Built by the server from a loan id the
    // database recognised; never a string stored as received.
    relatedKey: v.optional(v.string()),
    // True once a row that said "failed" became "sent": the message went out,
    // but not at the first attempt. Set by the writer, never by a caller.
    deliveredOnRetry: v.optional(v.boolean()),
    // One row per key. Convex has no unique constraint, so uniqueness is
    // enforced by automationEvents.record, the only writer, which looks the
    // key up through the index and updates the row if it exists. Inside a
    // mutation that check-then-write is atomic.
    idempotencyKey: v.string(),
    // How many delivery attempts this row reflects.
    attempts: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_key", ["idempotencyKey"])
    .index("by_loan", ["loanId"]),
});
