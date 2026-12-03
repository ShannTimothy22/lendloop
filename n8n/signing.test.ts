// @vitest-environment node
/// <reference types="vite/client" />
// The signature is implemented twice: convex/hmac.ts (Web Crypto) and the
// Code nodes of the three workflows (Node's crypto). This file runs both and
// lets each side check the other's work:
//
//   n8n signs      -> convex/hmac.ts verifies   (n8n -> Convex endpoints)
//   hmac.ts signs  -> workflow 1 verifies       (Convex -> n8n webhook)
//
// What is signed is  timestamp.method.path.rawBody , so a request is valid
// only for the one endpoint it was made for. The second half of each test is
// that claim: the same signed request, presented anywhere else, is refused.
import { createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  signRequest,
  verifyRequest,
} from "../convex/hmac";
import { runCodeNode } from "./codeNode";
import errorWorkflowFile from "./workflows/error-report.json?raw";
import reminderWorkflowFile from "./workflows/overdue-reminders.json?raw";
import notificationWorkflowFile from "./workflows/request-notification.json?raw";

type WorkflowNode = {
  name: string;
  type: string;
  parameters: Record<string, unknown> & { jsCode?: string };
};
type Workflow = {
  nodes: WorkflowNode[];
  connections: Record<string, { main: { node: string }[][] }>;
};
const reminders: Workflow = JSON.parse(reminderWorkflowFile);
const errors: Workflow = JSON.parse(errorWorkflowFile);
const notifications: Workflow = JSON.parse(notificationWorkflowFile);
const nodeOf = (workflow: Workflow, name: string) =>
  workflow.nodes.find((node) => node.name === name)!;

// One secret per direction, as in the app.
const CONVEX_HTTP_SECRET = "n8n-to-convex-secret-".padEnd(48, "h");
const N8N_WEBHOOK_SECRET = "convex-to-n8n-secret-".padEnd(48, "w");
const ENV = {
  CONVEX_HTTP_SECRET,
  N8N_WEBHOOK_SECRET,
  CONVEX_SITE_URL: "https://example.test",
};

/** Every endpoint Convex serves (convex/http.ts; http.test.ts pins the list). */
const CONVEX_PATHS = [
  "/automation/overdue-loans",
  "/automation/reminder-result",
  "/automation/workflow-error",
];

// ---------------------------------------------------------------------------
// n8n signs, Convex verifies
// ---------------------------------------------------------------------------

const LOAN = { loanId: "jd7abc123", reminderDate: "2026-06-20" };
const FAILURE = {
  workflow: { id: "lendloopRequestNotif1", name: "LendLoop 1: Request notification" },
  execution: { id: "41", lastNodeExecuted: "Send email", error: { message: "x" } },
};

/** Each node in the workflows that signs a request for Convex. */
const SIGNERS: {
  label: string;
  workflow: Workflow;
  node: string;
  path: string;
  scope: Parameters<typeof runCodeNode>[1];
}[] = [
  {
    label: "workflow 2 asking for the overdue loans",
    workflow: reminders,
    node: "Sign the request",
    path: "/automation/overdue-loans",
    scope: {},
  },
  {
    label: "workflow 2 reporting a reminder as sent",
    workflow: reminders,
    node: "Sign result: sent",
    path: "/automation/reminder-result",
    scope: { nodes: { "One reminder per loan": LOAN } },
  },
  {
    label: "workflow 2 reporting a reminder as failed",
    workflow: reminders,
    node: "Sign result: failed",
    path: "/automation/reminder-result",
    scope: { nodes: { "One reminder per loan": LOAN } },
  },
  {
    label: "workflow 3 reporting a failed run",
    workflow: errors,
    node: "Sign the error report",
    path: "/automation/workflow-error",
    scope: { input: FAILURE },
  },
];

describe.each(SIGNERS)("n8n signs, Convex verifies: $label", (signer) => {
  type Signed = { url: string; timestamp: string; signature: string; rawBody?: string };
  const sign = async () =>
    (await runCodeNode(nodeOf(signer.workflow, signer.node).parameters.jsCode!, {
      env: ENV,
      ...signer.scope,
    })) as Signed;
  /** The request as Convex would receive it at `path`, by `method`. */
  const received = (signed: Signed, method: string, path: string) => ({
    secret: CONVEX_HTTP_SECRET,
    method,
    path,
    rawBody: signed.rawBody ?? "",
    headers: new Headers({
      [TIMESTAMP_HEADER]: signed.timestamp,
      [SIGNATURE_HEADER]: signed.signature,
    }),
    nowMs: Date.now(),
  });

  test("the request is addressed to the path it signed, and Convex accepts it there", async () => {
    const signed = await sign();

    expect(new URL(signed.url).pathname).toBe(signer.path);
    expect(await verifyRequest(received(signed, "POST", signer.path))).toEqual({ ok: true });
  });

  test("the same request presented at any other Convex endpoint is refused", async () => {
    const signed = await sign();

    for (const elsewhere of CONVEX_PATHS.filter((path) => path !== signer.path)) {
      expect(
        await verifyRequest(received(signed, "POST", elsewhere)),
        elsewhere,
      ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
    }
  });

  test("and so is the same request by another method", async () => {
    const signed = await sign();

    expect(await verifyRequest(received(signed, "GET", signer.path))).toEqual({
      ok: false,
      reason: "BAD_SIGNATURE",
    });
  });

  test("it is not valid for the other direction: n8n's own webhook would not take it", async () => {
    const signed = await sign();

    expect(
      await verifyRequest({
        ...received(signed, "POST", "/webhook/lendloop-loan-events"),
        secret: N8N_WEBHOOK_SECRET,
      }),
    ).toEqual({ ok: false, reason: "BAD_SIGNATURE" });
  });

  test("the HTTP node sends what was signed: a POST to that address, nothing typed in by hand", () => {
    const [[next]] = signer.workflow.connections[signer.node].main;
    const http = nodeOf(signer.workflow, next.node);

    expect(http.type).toBe("n8n-nodes-base.httpRequest");
    expect(http.parameters.method).toBe("POST");
    expect(http.parameters.url).toBe("={{ $json.url }}");
    // The method that is signed is written once, next to the path.
    expect(nodeOf(signer.workflow, signer.node).parameters.jsCode).toContain(
      `sign('POST', '${signer.path}', `,
    );
  });
});

test("n8n signs requests for exactly the endpoints Convex serves", () => {
  expect([...new Set(SIGNERS.map((signer) => signer.path))].sort()).toEqual(CONVEX_PATHS);
});

// ---------------------------------------------------------------------------
// Convex signs, workflow 1 verifies
// ---------------------------------------------------------------------------

describe("Convex signs, n8n verifies: the loan-event webhook", () => {
  const VERIFY = nodeOf(notifications, "Verify signature and timestamp").parameters.jsCode!;
  const WEBHOOK = nodeOf(notifications, "Loan event webhook").parameters as {
    httpMethod: string;
    path: string;
  };
  // What n8n serves this workflow at.
  const TARGET = { method: WEBHOOK.httpMethod, path: `/webhook/${WEBHOOK.path}` };
  const BODY = JSON.stringify({
    eventId: "loan:jd7abc123:request_created",
    event: "request_created",
    loanId: "jd7abc123",
    toolName: "Drill",
    startDate: "2026-06-20",
    endDate: "2026-06-22",
    recipient: { name: "Alice", email: "alice@lendloop.invalid" },
    actedBy: { role: "borrower", name: "Bob" },
  });

  /** What the Verify node makes of a request with these headers and body. */
  const verify = (headers: Record<string, string>, body = BODY) =>
    runCodeNode(VERIFY, {
      env: ENV,
      input: { headers },
      rawBody: Buffer.from(body, "utf8"),
    });
  const signedFor = (target: { method: string; path: string }, secret = N8N_WEBHOOK_SECRET) =>
    signRequest(secret, { ...target, rawBody: BODY }, Date.now());

  test("the node checks against the method and path its own webhook is served at", () => {
    expect(TARGET).toEqual({ method: "POST", path: "/webhook/lendloop-loan-events" });
    expect(VERIFY).toContain(`const METHOD = '${TARGET.method}';`);
    expect(VERIFY).toContain(`const PATH = '${TARGET.path}';`);
  });

  test("a request signed by convex/hmac.ts for this webhook is accepted", async () => {
    const result = await verify(await signedFor(TARGET));

    expect(result).toMatchObject({
      valid: true,
      duplicate: false,
      to: "alice@lendloop.invalid",
    });
  });

  test("a valid signature made for another path is refused", async () => {
    for (const path of [
      "/webhook/some-other-workflow",
      "/webhook-test/lendloop-loan-events",
      "/automation/reminder-result",
      "/webhook/lendloop-loan-events/",
    ]) {
      expect(await verify(await signedFor({ method: "POST", path })), path).toEqual({
        valid: false,
        reason: "BAD_SIGNATURE",
      });
    }
  });

  test("a valid signature made for another method is refused", async () => {
    expect(await verify(await signedFor({ ...TARGET, method: "GET" }))).toEqual({
      valid: false,
      reason: "BAD_SIGNATURE",
    });
  });

  test("a signature made the old way, over timestamp and body only, is refused", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", N8N_WEBHOOK_SECRET)
      .update(`${timestamp}.${BODY}`)
      .digest("hex");

    expect(
      await verify({ [TIMESTAMP_HEADER]: timestamp, [SIGNATURE_HEADER]: signature }),
    ).toEqual({ valid: false, reason: "BAD_SIGNATURE" });
  });

  test("the other direction's secret, a changed body and a missing header are still refused", async () => {
    const good = await signedFor(TARGET);

    expect(await verify(await signedFor(TARGET, CONVEX_HTTP_SECRET))).toEqual({
      valid: false,
      reason: "BAD_SIGNATURE",
    });
    expect(await verify(good, BODY.replace("Drill", "Saw"))).toEqual({
      valid: false,
      reason: "BAD_SIGNATURE",
    });
    expect(await verify({ [TIMESTAMP_HEADER]: good[TIMESTAMP_HEADER] })).toEqual({
      valid: false,
      reason: "MISSING_HEADERS",
    });
  });
});
