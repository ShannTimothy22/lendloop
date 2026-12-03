// Convex -> n8n: tell someone that a borrow request was created or changed.
//
// The pieces, in the order they run:
//
//   1. scheduleLoanNotification   called inside the loan mutation. It only
//                                 schedules step 2; it sends nothing itself.
//   2. deliver (internal action)  runs AFTER the mutation has committed, on
//                                 its own. Builds the payload, signs it,
//                                 POSTs it to n8n, records the outcome and
//                                 reschedules itself if it should retry.
//   3. prepare (internal query)   the one place that decides who is told and
//                                 exactly which fields leave the database.
//
// Why an action scheduled from the mutation, and not a fetch in the mutation:
// a mutation cannot call the network at all, and more importantly the two
// must not share a fate. Scheduling is part of the mutation's transaction, so
// the notification is queued if and only if the loan change is saved. From
// there the action can fail in any way it likes; the loan change is already
// committed and nothing here can roll it back.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Infer } from "convex/values";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import { MIN_SECRET_LENGTH, isSignablePath, signRequest } from "./hmac";
import type { LoanActor, LoanStatus } from "./loanStatus";
import { loanActorValidator, notificationTypeValidator } from "./schema";

export type NotificationType = Infer<typeof notificationTypeValidator>;

/**
 * Stands in for the tool's name in the rare case the listing no longer
 * exists when an event happens. (Open loans block removal, so in practice a
 * loan that can still change always has its tool.)
 */
export const REMOVED_TOOL_NAME = "a tool that is no longer listed";

/** One try, then up to three retries. */
export const MAX_ATTEMPTS = 4;

/** Wait before attempt 2, 3 and 4. Each longer than the last. */
const RETRY_DELAYS_MS = [5_000, 30_000, 120_000];

/** n8n gets this long to answer before the attempt counts as failed. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The event a status change is announced as. */
export function notificationTypeFor(to: LoanStatus): NotificationType | null {
  switch (to) {
    case "approved":
      return "request_approved";
    case "declined":
      return "request_declined";
    case "cancelled":
      return "request_cancelled";
    case "returned":
      return "loan_returned";
    case "requested":
      // A loan is created as "requested"; nothing transitions into it.
      return null;
  }
}

/**
 * The idempotency key of a notification: one per loan and event. The state
 * machine allows each event at most once per loan, so this identifies the
 * notification, however many times delivery is attempted. It is used twice:
 * as the key of the automationEvents record (one row, not one per attempt)
 * and as `eventId` in the payload (one email, not one per attempt).
 */
export function notificationKey(
  loanId: Id<"loans">,
  type: NotificationType,
): string {
  return `loan:${loanId}:${type}`;
}

/**
 * Who is told: always the party who did NOT act. They are the one who does
 * not already know.
 *
 *   borrower acted (asked, or cancelled)             -> the owner
 *   owner acted (approved, declined, returned,
 *                or cancelled a booking)             -> the borrower
 *   admin acted (removed the listing)                -> the borrower
 */
export function recipientOf(actedBy: LoanActor): "owner" | "borrower" {
  return actedBy === "borrower" ? "owner" : "borrower";
}

/**
 * Queues a notification for a loan event. Called from inside the mutation
 * that made the change, with values that mutation derived itself; nothing
 * here comes from client arguments.
 *
 * toolName is captured now because the listing may be gone by the time the
 * action runs (an admin removal cancels requests and deletes the tool in one
 * mutation). Nothing personal is put in the scheduled arguments: who the
 * recipient is and their email are looked up at send time, so a queued job
 * holds no email and always uses the address that is verified at that moment.
 *
 * It must never be the reason a loan action fails, so it does not throw.
 */
export async function scheduleLoanNotification(
  ctx: MutationCtx,
  event: {
    loanId: Id<"loans">;
    type: NotificationType;
    actedBy: LoanActor;
    toolName: string;
  },
): Promise<void> {
  try {
    await ctx.scheduler.runAfter(0, internal.notifications.deliver, {
      ...event,
      attempt: 1,
    });
  } catch (error) {
    // Losing a notification is bad; losing the loan change because of it
    // would be worse. Logged without any personal data.
    console.error(
      `Could not schedule ${event.type} notification for loan ${event.loanId}`,
      error,
    );
  }
}

const eventArgs = {
  loanId: v.id("loans"),
  type: notificationTypeValidator,
  actedBy: loanActorValidator,
  toolName: v.string(),
};

/**
 * The payload sent to n8n, and nothing else. This validator is the
 * data-minimization rule in executable form: `prepare` returns through it,
 * and Convex throws if a handler returns a field that is not listed. Adding
 * a field to what leaves the system therefore requires editing this, on
 * purpose.
 *
 * Deliberately absent: user ids, the acting person's email, the token
 * identifier, the tool's description and condition, and the name of an admin.
 */
const payloadValidator = v.object({
  // The event's idempotency key (see notificationKey). It is identical on
  // every retry of the same event, so the receiver can tell "the same event
  // again" from "a new event" and send the email only once. Being part of
  // the body, it is covered by the signature.
  eventId: v.string(),
  event: notificationTypeValidator,
  loanId: v.id("loans"),
  toolName: v.string(),
  startDate: v.string(),
  endDate: v.string(),
  // The only email in the payload is the address the message is going to.
  recipient: v.object({ name: v.string(), email: v.string() }),
  // Who did it, so the message can say "Bob asked ..." A display name the
  // recipient already sees in the app. For an admin there is only the role.
  actedBy: v.object({
    role: loanActorValidator,
    name: v.optional(v.string()),
  }),
});

/**
 * Decides who is told and builds their payload, or says why nothing is sent.
 * Internal: only the action below can call it.
 */
export const prepare = internalQuery({
  args: eventArgs,
  returns: v.union(
    v.object({ kind: v.literal("send"), payload: payloadValidator }),
    v.object({ kind: v.literal("skip"), reason: v.string() }),
  ),
  handler: async (ctx, args) => {
    const skip = (reason: string) => ({ kind: "skip" as const, reason });

    const loan = await ctx.db.get("loans", args.loanId);
    if (loan === null) {
      return skip("LOAN_NOT_FOUND");
    }
    const recipientIs = recipientOf(args.actedBy);
    const recipient = await ctx.db.get(
      "users",
      recipientIs === "owner" ? loan.ownerId : loan.borrowerId,
    );
    if (recipient === null) {
      return skip("RECIPIENT_NOT_FOUND");
    }
    // users.email is present only when Clerk reported it as verified (see
    // users.store). No address we can vouch for means no message, and that
    // is recorded rather than dropped.
    if (recipient.email === undefined) {
      return skip("NO_VERIFIED_EMAIL");
    }

    // The acting party's display name. An admin is not named: the borrower
    // needs to know the listing was removed, not by which admin.
    const actor =
      args.actedBy === "admin"
        ? null
        : await ctx.db.get(
            "users",
            args.actedBy === "owner" ? loan.ownerId : loan.borrowerId,
          );

    return {
      kind: "send" as const,
      payload: {
        eventId: notificationKey(loan._id, args.type),
        event: args.type,
        loanId: loan._id,
        toolName: args.toolName,
        startDate: loan.startDate,
        endDate: loan.endDate,
        recipient: { name: recipient.name, email: recipient.email },
        actedBy:
          actor === null
            ? { role: args.actedBy }
            : { role: args.actedBy, name: actor.name },
      },
    };
  },
});

/**
 * Where the webhook goes, or null if the setting cannot be used.
 *
 * The URL is configuration, set by whoever deploys, never user input. It is
 * still checked, because the request carries a person's email address:
 *   - it must be https, so the address and the signature are not readable in
 *     transit. Plain http is allowed only to this machine (a local n8n);
 *   - it must not embed credentials, which would end up in logs;
 *   - its path must be one that can be signed (the signature covers the
 *     path, see convex/hmac.ts), and it must have no query string, which
 *     would travel outside the signature.
 */
function usableWebhookUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const schemeOk =
    url.protocol === "https:" || (url.protocol === "http:" && isLocal);
  if (!schemeOk || url.username !== "" || url.password !== "") {
    return null;
  }
  if (!isSignablePath(url.pathname) || url.search !== "" || url.hash !== "") {
    return null;
  }
  return url.toString();
}

/** Worth trying again: the receiver was busy or briefly unavailable. */
function isRetryable(httpStatus: number): boolean {
  return httpStatus >= 500 || httpStatus === 408 || httpStatus === 429;
}

type Outcome =
  | { status: "sent" }
  | { status: "skipped"; reason: string }
  | { status: "failed"; reason: string; retry: boolean };

/**
 * Delivers one notification and records what happened. Internal, and only
 * ever started by the scheduler.
 *
 * Every path ends in a record: sent, skipped (with the reason) or failed
 * (with the reason). Nothing is thrown past this function and nothing fails
 * silently.
 *
 * Retries: a network error, a timeout, 5xx, 408 or 429 are retried with
 * growing delays, by scheduling this action again. That way a retry survives
 * this action being cut off, and no action sits waiting for minutes. Other
 * 4xx answers are not retried: a 401 means our signature was rejected, which
 * a second try will not change. Each attempt is signed again, since a
 * signature made for the first attempt is stale by the last.
 */
export const deliver = internalAction({
  args: { ...eventArgs, attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { attempt, ...event } = args;

    let outcome: Outcome;
    try {
      outcome = await attemptDelivery(event, (prepareArgs) =>
        ctx.runQuery(internal.notifications.prepare, prepareArgs),
      );
    } catch (error) {
      // A bug in this code, not a delivery problem. Still recorded.
      console.error(
        `Notification ${event.type} for loan ${event.loanId} crashed`,
        error,
      );
      outcome = { status: "failed", reason: "INTERNAL_ERROR", retry: false };
    }

    await ctx.runMutation(internal.automationEvents.record, {
      loanId: event.loanId,
      type: event.type,
      idempotencyKey: notificationKey(event.loanId, event.type),
      recipient: recipientOf(event.actedBy),
      status: outcome.status,
      reason: outcome.status === "sent" ? undefined : outcome.reason,
      attempt,
    });

    if (outcome.status === "failed" && outcome.retry && attempt < MAX_ATTEMPTS) {
      await ctx.scheduler.runAfter(
        RETRY_DELAYS_MS[attempt - 1],
        internal.notifications.deliver,
        { ...event, attempt: attempt + 1 },
      );
    }
    return null;
  },
});

type Config =
  | { kind: "ok"; url: string; secret: string }
  | { kind: "missing" }
  | { kind: "invalid" };

/**
 * The two settings, from the deployment's environment variables: never from
 * code and never from the database.
 */
function readConfig(): Config {
  const configuredUrl = process.env.N8N_WEBHOOK_URL;
  const secret = process.env.N8N_WEBHOOK_SECRET;
  if (!configuredUrl || !secret) {
    return { kind: "missing" };
  }
  const url = usableWebhookUrl(configuredUrl);
  if (url === null || secret.length < MIN_SECRET_LENGTH) {
    return { kind: "invalid" };
  }
  return { kind: "ok", url, secret };
}

async function attemptDelivery(
  event: {
    loanId: Id<"loans">;
    type: NotificationType;
    actedBy: LoanActor;
    toolName: string;
  },
  prepareNotification: (
    args: typeof event,
  ) => Promise<
    | { kind: "send"; payload: Record<string, unknown> }
    | { kind: "skip"; reason: string }
  >,
): Promise<Outcome> {
  // Checked before any personal data is read: a deployment without n8n never
  // even looks up an email.
  const config = readConfig();
  if (config.kind === "missing") {
    return { status: "skipped", reason: "NOT_CONFIGURED" };
  }
  if (config.kind === "invalid") {
    // Set, but wrong. Not retried: only a person can fix it.
    return { status: "failed", reason: "INVALID_CONFIG", retry: false };
  }

  const prepared = await prepareNotification(event);
  if (prepared.kind === "skip") {
    return { status: "skipped", reason: prepared.reason };
  }
  // Serialized once: these exact bytes are what is signed and what is sent.
  return await postSigned(config, JSON.stringify(prepared.payload));
}

/**
 * Signs one body and POSTs it to n8n. The signature names the method and the
 * path of the webhook, so it is good for that workflow's webhook only.
 */
async function postSigned(
  config: { url: string; secret: string },
  rawBody: string,
): Promise<Outcome> {
  const signature = await signRequest(
    config.secret,
    { method: "POST", path: new URL(config.url).pathname, rawBody },
    Date.now(),
  );

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...signature },
      body: rawBody,
      signal: controller.signal,
      // Never follow a redirect: it would hand the signed body, with the
      // recipient's email, to whatever address the answer names.
      redirect: "manual",
    });
  } catch {
    // Unreachable, DNS failure, or our own timeout. The error text is not
    // stored: it can contain the URL.
    return { status: "failed", reason: "NETWORK_ERROR", retry: true };
  } finally {
    clearTimeout(timer);
  }

  if (response.ok) {
    return { status: "sent" };
  }
  // Only the status code is kept. The response body is ignored: it is
  // whatever the other side chose to send.
  return {
    status: "failed",
    reason: `HTTP_${response.status}`,
    retry: isRetryable(response.status),
  };
}

/**
 * Connection test: sends one signed, clearly fake notification to n8n and
 * reports what came back. It lets whoever sets the project up check the URL,
 * the tunnel and the shared secret without needing two accounts and a loan.
 *
 *   npx convex run notifications:ping
 *
 * Internal, so only someone with deploy access can run it. It reads and
 * writes nothing in the database, and the recipient is an address under
 * ".invalid", a top-level domain reserved so that it can never be delivered
 * to a real mailbox.
 */
export const ping = internalAction({
  args: {},
  returns: v.object({ ok: v.boolean(), detail: v.string() }),
  handler: async () => {
    const config = readConfig();
    if (config.kind === "missing") {
      return {
        ok: false,
        detail:
          "NOT_CONFIGURED: set N8N_WEBHOOK_URL and N8N_WEBHOOK_SECRET on this deployment.",
      };
    }
    if (config.kind === "invalid") {
      return {
        ok: false,
        detail: `INVALID_CONFIG: the URL must be https (http only for localhost) and the secret at least ${MIN_SECRET_LENGTH} characters.`,
      };
    }
    const today = new Date().toISOString().slice(0, 10);
    const outcome = await postSigned(
      config,
      JSON.stringify({
        // Unique per run: a repeated test must not be dropped as a duplicate.
        eventId: `connection-test:${Date.now()}`,
        event: "request_created",
        loanId: "connection-test",
        toolName: "Connection test (not a real loan)",
        startDate: today,
        endDate: today,
        recipient: { name: "LendLoop tester", email: "tester@lendloop.invalid" },
        actedBy: { role: "borrower", name: "The connection test" },
      }),
    );
    if (outcome.status === "sent") {
      return { ok: true, detail: "n8n accepted the signed test notification." };
    }
    const hint =
      outcome.reason === "HTTP_401"
        ? " n8n rejected the signature: the secret differs between Convex and n8n, or the clocks are more than a few minutes apart."
        : outcome.reason === "HTTP_404"
          ? " The URL is reachable but no active workflow listens on that path."
          : outcome.reason === "NETWORK_ERROR"
            ? " n8n could not be reached: is the tunnel running, and is the URL current?"
            : "";
    return { ok: false, detail: `${outcome.reason}.${hint}` };
  },
});
