// HTTP endpoints, called by n8n. Convex serves these at the deployment's
// ".convex.site" address.
//
// Every handler here is built with signedHttpAction (convex/functions.ts),
// which verifies the HMAC signature before the handler runs. The raw
// httpAction builder cannot be imported in this file (ESLint), and
// http.test.ts fails if a route is registered with any other kind of handler.

import { httpRouter } from "convex/server";
import { ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import {
  jsonResponse,
  signedHttpAction,
  type ErrorCode,
} from "./functions";

const http = httpRouter();

/**
 * Parses a verified body as a JSON object with exactly the allowed keys, all
 * strings. Returns null for anything else, so each endpoint accepts only the
 * shape it was written for and nothing a caller might add.
 */
function strictStringObject<Key extends string>(
  rawBody: string,
  required: readonly Key[],
  optional: readonly Key[] = [],
): Record<Key, string | undefined> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const entries = Object.entries(parsed);
  const allowed = new Set<string>([...required, ...optional]);
  const wellFormed =
    entries.every(([key, value]) => allowed.has(key) && typeof value === "string") &&
    required.every((key) => key in parsed);
  return wellFormed ? (parsed as Record<Key, string | undefined>) : null;
}

/** Our own expected failures become 4xx answers; anything else is a 500. */
function errorResponse(error: unknown): Response {
  if (error instanceof ConvexError) {
    const code = (error.data as { code?: ErrorCode }).code;
    if (code === "NOT_FOUND") return jsonResponse(404, { error: "not found" });
    if (code === "INVALID_INPUT") return jsonResponse(400, { error: "invalid request" });
  }
  throw error;
}

/**
 * The overdue loans to remind about today. See reminders.collectOverdue for
 * what is returned and why it is a mutation behind a GET.
 */
http.route({
  path: "/automation/overdue-loans",
  method: "GET",
  handler: signedHttpAction(async (ctx) => {
    const result = await ctx.runMutation(internal.reminders.collectOverdue, {});
    return jsonResponse(200, result);
  }),
});

/**
 * The outcome of one reminder: { loanId, reminderDate, status, reason? }.
 * Idempotent on loanId + reminderDate.
 */
http.route({
  path: "/automation/reminder-result",
  method: "POST",
  handler: signedHttpAction(async (ctx, { rawBody }) => {
    const body = strictStringObject(
      rawBody,
      ["loanId", "reminderDate", "status"],
      ["reason"],
    );
    if (body === null || (body.status !== "sent" && body.status !== "failed")) {
      return jsonResponse(400, { error: "invalid request" });
    }
    try {
      await ctx.runMutation(internal.reminders.recordResult, {
        loanId: body.loanId!,
        reminderDate: body.reminderDate!,
        status: body.status,
        reason: body.reason,
      });
    } catch (error) {
      return errorResponse(error);
    }
    return jsonResponse(200, { ok: true });
  }),
});

/**
 * A run of an n8n workflow failed: { workflowId, workflowName, executionId,
 * node, eventId? }. Sent by the error workflow. Idempotent on workflowId +
 * executionId. eventId names the notification the run was handling, when the
 * run knew; see recordWorkflowError for how far it is trusted.
 */
http.route({
  path: "/automation/workflow-error",
  method: "POST",
  handler: signedHttpAction(async (ctx, { rawBody }) => {
    const body = strictStringObject(
      rawBody,
      ["workflowId", "workflowName", "executionId", "node"],
      ["eventId"],
    );
    if (body === null) {
      return jsonResponse(400, { error: "invalid request" });
    }
    try {
      await ctx.runMutation(internal.automationEvents.recordWorkflowError, {
        workflowId: body.workflowId!,
        workflowName: body.workflowName!,
        executionId: body.executionId!,
        node: body.node!,
        eventId: body.eventId,
      });
    } catch (error) {
      return errorResponse(error);
    }
    return jsonResponse(200, { ok: true });
  }),
});

export default http;
