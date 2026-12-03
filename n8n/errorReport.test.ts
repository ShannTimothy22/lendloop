// @vitest-environment node
/// <reference types="vite/client" />
// Runs the error workflow's signing node for real, on made-up failures, and
// looks at what it would send to Convex.
//
// This is the code that sits between an n8n error (whose text can quote an
// email address or anything else from the run) and the app's log. The claim
// under test: of that text, only an exactly shaped event id ever leaves n8n.
//
// It needs `new Function` and node:crypto, which the edge-runtime environment
// used for the Convex tests does not allow, hence the environment line above.
import { createHmac } from "node:crypto";
import * as nodeCrypto from "node:crypto";
import { describe, expect, test } from "vitest";
import errorWorkflowFile from "./workflows/error-report.json?raw";
import notificationWorkflowFile from "./workflows/request-notification.json?raw";

type WorkflowNode = { name: string; parameters: Record<string, string> };
const nodeOf = (file: string, name: string): WorkflowNode =>
  JSON.parse(file).nodes.find((node: WorkflowNode) => node.name === name);

const CODE = nodeOf(errorWorkflowFile, "Sign the error report").parameters.jsCode;
const SECRET = "n8n-to-convex-secret-".padEnd(48, "h");
const ENV = { CONVEX_HTTP_SECRET: SECRET, CONVEX_SITE_URL: "https://example.test/" };

type Signed = { url: string; rawBody: string; timestamp: string; signature: string };

/** Runs the Code node the way n8n does: its text as a function body. */
function run(failure: unknown, env: Record<string, string> = ENV): Signed {
  const body = new Function("require", "$env", "$input", CODE);
  const output = body(
    (name: string) => {
      if (name !== "crypto") throw new Error(`unexpected require: ${name}`);
      return nodeCrypto;
    },
    env,
    { first: () => ({ json: failure }) },
  );
  return output[0].json;
}

const failure = (message: unknown, node = "Email could not be sent") => ({
  workflow: { id: "lendloopRequestNotif1", name: "LendLoop 1: Request notification" },
  execution: {
    id: "41",
    url: "http://localhost:5678/workflow/x/executions/41",
    lastNodeExecuted: node,
    mode: "webhook",
    error: { message, stack: "Error: at bob@example.com (smtp.js:1:1)" },
  },
});
const report = (message: unknown, node?: string) =>
  JSON.parse(run(failure(message, node)).rawBody);

const WHERE = {
  workflowId: "lendloopRequestNotif1",
  workflowName: "LendLoop 1: Request notification",
  executionId: "41",
  node: "Email could not be sent",
};

describe("what the error workflow sends to Convex", () => {
  test("a run that named its event: where it failed, plus that event id", () => {
    expect(
      report("Email could not be sent [event loan:jd7abc123:request_approved]"),
    ).toEqual({ ...WHERE, eventId: "loan:jd7abc123:request_approved" });
  });

  test("a run that named no event: where it failed, and nothing else", () => {
    expect(report("connect ECONNREFUSED 172.18.0.3:1025", "Send email")).toEqual({
      ...WHERE,
      node: "Send email",
    });
  });

  test("a mail server's error text never leaves n8n", () => {
    const signed = run(
      failure("550 5.1.1 <bob@example.com>: Recipient address rejected", "Send email"),
    );

    expect(Object.keys(JSON.parse(signed.rawBody)).sort()).toEqual([
      "executionId",
      "node",
      "workflowId",
      "workflowName",
    ]);
    expect(JSON.stringify(signed)).not.toMatch(/bob|example\.com|550|rejected|smtp/);
  });

  test("when the text has both, the id is taken and the rest is left behind", () => {
    const signed = run(
      failure(
        "Could not mail bob@example.com [event loan:jd7abc123:loan_returned] (550 rejected)",
      ),
    );

    expect(JSON.parse(signed.rawBody)).toEqual({
      ...WHERE,
      eventId: "loan:jd7abc123:loan_returned",
    });
    expect(JSON.stringify(signed)).not.toMatch(/bob|example\.com|550|rejected/);
  });

  test.each([
    ["a reminder's key", "[event reminder:jd7abc123:2026-06-20]"],
    ["another run's key", "[event error:lendloopRequestNotif1:41]"],
    ["white space in the id", "[event loan:jd7 abc:request_approved]"],
    ["an address where the id should be", "[event loan:bob@example.com:request_approved]"],
    ["punctuation in the id", "[event loan:jd7-abc.123:request_approved]"],
    ["markup where the event should be", "[event loan:jd7abc123:<script>]"],
    ["an extra part", "[event loan:jd7abc123:request_approved:more]"],
    ["an over-long id", `[event loan:${"x".repeat(65)}:request_approved]`],
    ["no brackets", "event loan:jd7abc123:request_approved"],
    ["no message at all", undefined],
    ["a message that is not text", { toString: null }],
  ])("%s is not taken for an event id", (_label, message) => {
    expect(report(message)).toEqual(WHERE);
  });

  test("the body is signed the way convex/hmac.ts verifies it, and sent to the one endpoint", () => {
    const signed = run(failure("x [event loan:jd7abc123:request_created]"));

    expect(signed.url).toBe("https://example.test/automation/workflow-error");
    expect(signed.timestamp).toMatch(/^\d{10}$/);
    expect(signed.signature).toBe(
      createHmac("sha256", SECRET)
        .update(`${signed.timestamp}.POST./automation/workflow-error.${signed.rawBody}`)
        .digest("hex"),
    );
  });

  test("it refuses to sign without a real secret, or for a plain-http address on another machine", () => {
    const anything = failure("x");

    expect(() => run(anything, { ...ENV, CONVEX_HTTP_SECRET: "" })).toThrow(/CONVEX_HTTP_SECRET/);
    expect(() => run(anything, { ...ENV, CONVEX_HTTP_SECRET: "short" })).toThrow();
    expect(() => run(anything, { ...ENV, CONVEX_SITE_URL: "http://evil.example" })).toThrow(
      /CONVEX_SITE_URL/,
    );
    expect(() => run(anything, { ...ENV, CONVEX_SITE_URL: "" })).toThrow();
  });
});

describe("workflow 1 names its event when the email cannot be sent", () => {
  const workflow = JSON.parse(notificationWorkflowFile);
  const next = (name: string): string[][] =>
    (workflow.connections[name]?.main ?? []).map((branch: { node: string }[]) =>
      branch.map((link) => link.node),
    );
  const stop = workflow.nodes.find(
    (node: { name: string }) => node.name === "Email could not be sent",
  );

  test("a failed send goes to a node that stops the run with an error", () => {
    const email = workflow.nodes.find(
      (node: { name: string }) => node.name === "Send email",
    );

    // Still retried first; only then is the failure handed on.
    expect(email.retryOnFail).toBe(true);
    expect(email.onError).toBe("continueErrorOutput");
    expect(next("Send email")).toEqual([
      ["Remember event"],
      ["Email could not be sent"],
    ]);
    expect(stop.type).toBe("n8n-nodes-base.stopAndError");
    // Nothing runs after it: no "remember", no 200. The run fails, n8n
    // answers 500, the sender retries, and the error workflow is started.
    expect(next("Email could not be sent")).toEqual([]);
  });

  test("the error text it raises is fixed words plus the event id, in the shape the error workflow accepts", () => {
    const message: string = stop.parameters.errorMessage;

    expect(stop.parameters.errorType).toBe("errorMessage");
    expect(message).toBe(
      "=Email could not be sent [event {{ $('Verify signature and timestamp').first().json.eventId }}]",
    );
    // Nothing from the mail node's own error, and no address.
    expect(message).not.toMatch(/\$json|error\.|\.to\b|message/);

    // Filled in with a real-looking id, the error workflow picks it up.
    const filled = message
      .slice(1)
      .replace(/\{\{.*\}\}/, "loan:jd7abc123:request_declined");
    expect(report(filled).eventId).toBe("loan:jd7abc123:request_declined");
  });
});
