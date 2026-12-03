import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
// Internal functions are not client-callable, so they are not among the
// restricted builders (see convex/functions.ts).
import { internalMutation, type MutationCtx } from "./_generated/server";
import { adminQuery, fail } from "./functions";
import { AUTOMATION_LOG_LIMIT, OPEN_PROBLEMS_LIMIT } from "./limits";
import { notificationKey, type NotificationType } from "./notifications";
import {
  automationEventTypeValidator,
  automationStatusValidator,
  notificationTypeValidator,
} from "./schema";

export type AutomationEventInput = {
  loanId?: Id<"loans">;
  recipient?: "owner" | "borrower";
  detail?: string;
  relatedKey?: string;
  type: Doc<"automationEvents">["type"];
  idempotencyKey: string;
  status: Doc<"automationEvents">["status"];
  reason?: string;
  attempt: number;
};

/**
 * The only code that writes automationEvents.
 *
 * Writing is idempotent on idempotencyKey: the first call for a key inserts
 * the row, every later call updates that same row. A retry, or the same
 * result reported twice, therefore never produces a second record. The
 * lookup and the write happen inside one mutation, which Convex runs as a
 * serializable transaction, so two concurrent calls for a new key cannot both
 * insert.
 *
 * Two rules on updates:
 *   - a row that says "sent" stays "sent". The message went out; a stray late
 *     report of an earlier failed attempt must not make the log claim
 *     otherwise;
 *   - a row that said "failed" and becomes "sent" is marked deliveredOnRetry.
 *     Without the mark it would look like a clean first-time send, and the
 *     fact that something had gone wrong would vanish from the log. The mark
 *     is decided here from the row's own history; no caller can pass it.
 */
export async function recordAutomationEvent(
  ctx: MutationCtx,
  event: AutomationEventInput,
): Promise<void> {
  const now = Date.now();
  const existing = await ctx.db
    .query("automationEvents")
    .withIndex("by_key", (q) => q.eq("idempotencyKey", event.idempotencyKey))
    .unique();

  if (existing === null) {
    await ctx.db.insert("automationEvents", {
      loanId: event.loanId,
      type: event.type,
      idempotencyKey: event.idempotencyKey,
      status: event.status,
      recipient: event.recipient,
      reason: event.reason,
      detail: event.detail,
      relatedKey: event.relatedKey,
      attempts: event.attempt,
      createdAt: now,
      updatedAt: now,
    });
    return;
  }
  if (existing.status === "sent") {
    return;
  }
  await ctx.db.patch("automationEvents", existing._id, {
    status: event.status,
    // Passing undefined removes the field, so a row that becomes "sent" does
    // not keep the reason of an earlier failure.
    reason: event.reason,
    attempts: Math.max(existing.attempts, event.attempt),
    updatedAt: now,
    ...(existing.status === "failed" && event.status === "sent"
      ? { deliveredOnRetry: true }
      : {}),
  });
}

/**
 * recordAutomationEvent as an internal mutation, for the notification action
 * (an action has no database access of its own). Internal: never callable by
 * a browser.
 */
export const record = internalMutation({
  args: {
    loanId: v.id("loans"),
    type: automationEventTypeValidator,
    idempotencyKey: v.string(),
    status: automationStatusValidator,
    recipient: v.optional(v.union(v.literal("owner"), v.literal("borrower"))),
    reason: v.optional(v.string()),
    attempt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await recordAutomationEvent(ctx, args);
    return null;
  },
});

/**
 * How many of the newest events the admin list looks back over. More than it
 * returns (AUTOMATION_LOG_LIMIT), so that an open problem a little further
 * back is still found.
 */
const EVENT_SCAN_LIMIT = 300;

/**
 * Where a listed event stands:
 *
 *   sent                it went out at the first attempt. Nothing to see,
 *                       except that it happened.
 *   needs_attention     it did not go out and still has not: a failure that
 *                       was never followed by a delivery, or a message
 *                       skipped because notifications are not set up (only
 *                       whoever runs the deployment can fix that).
 *   delivered_on_retry  it failed, and the message went out afterwards.
 *   nothing_to_do       it was deliberately not sent for a reason that is
 *                       about a user's own account (no verified email). The
 *                       user is told on their loan; there is nothing here for
 *                       an admin to repair.
 */
const eventStateValidator = v.union(
  v.literal("sent"),
  v.literal("needs_attention"),
  v.literal("delivered_on_retry"),
  v.literal("nothing_to_do"),
);
type EventState = "sent" | "needs_attention" | "delivered_on_retry" | "nothing_to_do";

/**
 * The automation log, for admins: every recent notification, reminder and
 * failed n8n run, each with where it stands. Admin only (adminQuery checks
 * the caller's role in the database before this runs).
 *
 * Open problems come first and have their own allowance, so newer rows can
 * never push one off the list; then everything else. Each group is newest
 * first, and the whole list is capped. Filtering, searching and paging happen
 * in the browser, over these rows; they decide what is drawn, not what an
 * admin may see.
 *
 * This shows an admin nothing new: the same events are already on the loan
 * cards of loans.listAll, with the same reasons.
 *
 * Whether a failed n8n run is settled is not stored on its row. It is worked
 * out here, every time, from the notification the run was handling: if that
 * row now says "sent", the message got through. That cannot go stale, and it
 * gives the same answer whichever of the two was recorded first.
 *
 * It shows what happened and to which loan (the tool and its dates), not to
 * whom: no names, no emails, no ids of people or loans, no keys. An admin who
 * needs the people can find the loan in the loans list.
 */
export const recentEvents = adminQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("automationEvents"),
      type: automationEventTypeValidator,
      status: automationStatusValidator,
      state: eventStateValidator,
      reason: v.optional(v.string()),
      detail: v.optional(v.string()),
      at: v.number(),
      // Both null when the event is about no loan. toolName is also null
      // when the listing has since been removed.
      toolName: v.union(v.string(), v.null()),
      dates: v.union(
        v.object({ startDate: v.string(), endDate: v.string() }),
        v.null(),
      ),
    }),
  ),
  handler: async (ctx) => {
    // Bounded: the newest few hundred events are scanned, not the table.
    const recent = await ctx.db
      .query("automationEvents")
      .order("desc")
      .take(EVENT_SCAN_LIMIT);

    /** Was the notification under this key delivered? Each key is read once. */
    const deliveredByKey = new Map<string, Promise<boolean>>();
    const wasDelivered = (key: string): Promise<boolean> => {
      let answer = deliveredByKey.get(key);
      if (answer === undefined) {
        answer = ctx.db
          .query("automationEvents")
          .withIndex("by_key", (q) => q.eq("idempotencyKey", key))
          .unique()
          .then((row) => row?.status === "sent");
        deliveredByKey.set(key, answer);
      }
      return answer;
    };

    const stateOf = async (
      event: Doc<"automationEvents">,
    ): Promise<EventState> => {
      if (event.status === "sent") {
        return event.deliveredOnRetry === true ? "delivered_on_retry" : "sent";
      }
      if (event.status === "skipped") {
        return event.reason === "NOT_CONFIGURED"
          ? "needs_attention"
          : "nothing_to_do";
      }
      if (
        event.type === "workflow_error" &&
        event.relatedKey !== undefined &&
        (await wasDelivered(event.relatedKey))
      ) {
        return "delivered_on_retry";
      }
      return "needs_attention";
    };

    const listed = (
      await Promise.all(
        recent.map(async (event) => ({ event, state: await stateOf(event) })),
      )
    ).sort((a, b) => b.event.updatedAt - a.event.updatedAt);

    const open = listed
      .filter((entry) => entry.state === "needs_attention")
      .slice(0, OPEN_PROBLEMS_LIMIT);
    const rest = listed
      .filter((entry) => entry.state !== "needs_attention")
      .slice(0, AUTOMATION_LOG_LIMIT - open.length);

    // Many events belong to the same loan; each loan and tool is read once.
    const loans = new Map<Id<"loans">, Promise<Doc<"loans"> | null>>();
    const loanOf = (id: Id<"loans">) => {
      let loan = loans.get(id);
      if (loan === undefined) {
        loan = ctx.db.get("loans", id);
        loans.set(id, loan);
      }
      return loan;
    };
    const tools = new Map<Id<"tools">, Promise<Doc<"tools"> | null>>();
    const toolOf = (id: Id<"tools">) => {
      let tool = tools.get(id);
      if (tool === undefined) {
        tool = ctx.db.get("tools", id);
        tools.set(id, tool);
      }
      return tool;
    };

    return await Promise.all(
      [...open, ...rest].map(async ({ event, state }) => {
        const loan =
          event.loanId === undefined ? null : await loanOf(event.loanId);
        const tool = loan === null ? null : await toolOf(loan.toolId);
        return {
          _id: event._id,
          type: event.type,
          status: event.status,
          state,
          reason: event.reason,
          detail: event.detail,
          at: event.updatedAt,
          toolName: tool?.name ?? null,
          dates:
            loan === null
              ? null
              : { startDate: loan.startDate, endDate: loan.endDate },
        };
      }),
    );
  },
});

/** An n8n workflow or execution id: no separators, so keys cannot collide. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** A workflow or node name: letters, digits and a little punctuation. */
const LABEL_PATTERN = /^[\p{L}\p{N} .:()_-]{1,100}$/u;

const NOTIFICATION_TYPES: readonly string[] = notificationTypeValidator.members.map(
  (member) => member.value,
);
/**
 * A notification's event id, exactly as notificationKey builds it:
 * "loan:<id>:<event>". The id part may not contain a separator or white
 * space; whether it IS a loan id is for the database to say, below.
 */
const EVENT_ID_PATTERN = /^loan:([^:\s]{1,64}):([a-z_]{1,40})$/;

/**
 * Records that a run of an n8n workflow failed, as reported by the error
 * workflow. This is what keeps a failure from staying inside n8n, where
 * nobody using the app would see it.
 *
 * Idempotent on workflow + execution: the error workflow retrying its report
 * is the same record.
 *
 * The request was signed, but what it says is still checked. Every field
 * must match a narrow pattern, and there is deliberately no field for the
 * error message: a mail server's or an HTTP error can quote an email address
 * or other data from the run. The log keeps where it failed; the details stay
 * in n8n's own execution list, found by the execution id.
 *
 * The type, the status and the "error:" key prefix are fixed here, so this
 * can only ever create workflow-error records.
 *
 * eventId (optional) is the id of the notification the run was handling, if
 * the run knew: it is what lets the app say which loan a failure belongs to
 * and notice when that notification is delivered after all. It is a claim by
 * the sender and is treated as one:
 *   - it must have the exact shape of a notification's id, with a known
 *     event. Anything else, including a reminder's or another run's key, is
 *     refused outright;
 *   - the id inside it is resolved with normalizeId and the loan must exist.
 *     If not, the failure is still recorded (it happened), just without a
 *     link;
 *   - what is stored is the loan's own id and a key rebuilt here from it,
 *     not the string that arrived.
 * The link is read-only in effect: it decides what the admin's list shows
 * for THIS row. It gives no way to write to the notification's record.
 */
export const recordWorkflowError = internalMutation({
  args: {
    workflowId: v.string(),
    workflowName: v.string(),
    executionId: v.string(),
    node: v.string(),
    eventId: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (
      !ID_PATTERN.test(args.workflowId) ||
      !ID_PATTERN.test(args.executionId) ||
      !LABEL_PATTERN.test(args.workflowName) ||
      !LABEL_PATTERN.test(args.node)
    ) {
      fail("INVALID_INPUT", "Malformed workflow error report.");
    }

    let link: { loanId: Id<"loans">; relatedKey: string } | undefined;
    if (args.eventId !== undefined) {
      const parts = EVENT_ID_PATTERN.exec(args.eventId);
      if (parts === null || !NOTIFICATION_TYPES.includes(parts[2])) {
        fail("INVALID_INPUT", "Malformed workflow error report.");
      }
      const loanId = ctx.db.normalizeId("loans", parts[1]);
      const loan = loanId === null ? null : await ctx.db.get("loans", loanId);
      if (loan !== null) {
        link = {
          loanId: loan._id,
          relatedKey: notificationKey(loan._id, parts[2] as NotificationType),
        };
      }
    }

    await recordAutomationEvent(ctx, {
      ...link,
      type: "workflow_error",
      idempotencyKey: `error:${args.workflowId}:${args.executionId}`,
      status: "failed",
      reason: "WORKFLOW_ERROR",
      detail: `${args.workflowName} · ${args.node} · execution ${args.executionId}`,
      attempt: 1,
    });
    return null;
  },
});
