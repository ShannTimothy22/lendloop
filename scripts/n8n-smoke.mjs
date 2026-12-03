// npm run n8n:smoke
//
// Checks workflow 1 on its own, without Convex: posts a correctly signed
// sample event straight to the local n8n and expects one email in the mock
// inbox, then posts requests that must be refused and expects 401 and no
// further email. The valid event is also sent again twice and must not
// produce a second email. The secret is read from n8n/.env and never printed.
//
// It then checks the other direction, the Convex HTTP endpoints that n8n
// calls: unsigned and wrongly signed requests must get 401, a correctly
// signed one must be accepted, and a correctly signed one replayed to a
// different endpoint must get 401 too. The one valid call is the overdue
// list (only its size is printed). It writes what that call always writes
// and nothing else: a "skipped" record for an overdue borrower who has no
// verified email.
//
//   npm run n8n:smoke                 against http://localhost:5678
//   npm run n8n:smoke -- --tunnel     through the public tunnel and gateway
import { createHmac } from "node:crypto";
import { WEBHOOK_PATH, fail, readN8nEnv } from "./n8n-lib.mjs";

const MAILPIT = "http://localhost:8025";
const env = readN8nEnv();
const secret = env.N8N_WEBHOOK_SECRET;

let base = "http://localhost:5678";
if (process.argv.includes("--tunnel")) {
  const info = await fetch("http://localhost:2000/quicktunnel").then((r) => r.json());
  base = `https://${info.hostname}`;
}
const url = base + WEBHOOK_PATH;

// A new event id on every run, so that this run is not mistaken for a repeat
// of the last one. Within the run, the SAME body is sent more than once.
const sample = JSON.stringify({
  eventId: `smoke:${Date.now()}`,
  event: "request_created",
  loanId: "smoke-test",
  toolName: "Smoke test drill <b>not bold</b>",
  startDate: "2026-06-20",
  endDate: "2026-06-22",
  recipient: { name: "Smoke Tester", email: "smoke@lendloop.invalid" },
  actedBy: { role: "borrower", name: "The smoke test" },
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

// signature = hex( HMAC-SHA256( key, timestamp.method.path.body ) ), the
// third implementation of convex/hmac.ts (after the workflows' own). `target`
// is the method and path the signature is MADE FOR, which for the replay
// checks below is deliberately not where the request is then sent.
const sign = (key, timestamp, target, body) =>
  createHmac("sha256", key)
    .update(`${timestamp}.${target.method}.${target.path}.${body}`)
    .digest("hex");
const signedHeaders = (key, timestamp, target, body) => ({
  "x-lendloop-timestamp": String(timestamp),
  "x-lendloop-signature": sign(key, timestamp, target, body),
});
/** How requests were signed before the method and path were included. */
const oldStyleHeaders = (key, timestamp, body) => ({
  "x-lendloop-timestamp": String(timestamp),
  "x-lendloop-signature": createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex"),
});
const POST = (path) => ({ method: "POST", path });

async function post(body, headers) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
  return response.status;
}

async function inboxCount() {
  const response = await fetch(`${MAILPIT}/api/v1/messages?limit=1`);
  return (await response.json()).total;
}

const results = [];
async function check(label, expectedStatus, expectedNewMail, send) {
  const before = await inboxCount();
  const status = await send();
  // Give the mail a moment to land before counting.
  await new Promise((resolve) => setTimeout(resolve, 600));
  const newMail = (await inboxCount()) - before;
  const ok = status === expectedStatus && newMail === expectedNewMail;
  results.push(ok);
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${label}: HTTP ${status}, ${newMail} new email(s)` +
      (ok ? "" : `  (expected HTTP ${expectedStatus}, ${expectedNewMail})`),
  );
}

console.log(`Posting to ${url}\n`);
const now = nowSeconds();
const webhook = POST(WEBHOOK_PATH);

// The refusals come first, while the event is still new to the workflow: if
// one of them were wrongly accepted, it would show as an email, not as a
// harmless "already sent".
await check("wrong secret", 401, 0, () =>
  post(sample, signedHeaders("x".repeat(64), now, webhook, sample)),
);
await check("body changed after signing", 401, 0, () =>
  post(
    sample.replace("smoke@lendloop.invalid", "attacker@lendloop.invalid"),
    signedHeaders(secret, now, webhook, sample),
  ),
);
await check("timestamp six minutes old", 401, 0, () =>
  post(sample, signedHeaders(secret, now - 360, webhook, sample)),
);
await check("timestamp ten minutes ahead", 401, 0, () =>
  post(sample, signedHeaders(secret, now + 600, webhook, sample)),
);
await check("fresh timestamp on an old signature", 401, 0, () =>
  post(sample, {
    "x-lendloop-timestamp": String(now),
    "x-lendloop-signature": sign(secret, now - 3600, webhook, sample),
  }),
);
await check("no signature headers", 401, 0, () => post(sample, {}));
// The signature names the endpoint. One made, with the right secret, for a
// different path or method is not valid here.
await check("valid signature made for another path, replayed here", 401, 0, () =>
  post(sample, signedHeaders(secret, now, POST("/webhook/some-other-workflow"), sample)),
);
await check("valid signature made for a Convex endpoint, replayed here", 401, 0, () =>
  post(sample, signedHeaders(secret, now, POST("/automation/reminder-result"), sample)),
);
await check("valid signature made for another method", 401, 0, () =>
  post(sample, signedHeaders(secret, now, { method: "GET", path: WEBHOOK_PATH }, sample)),
);
await check("signed the old way, without method and path", 401, 0, () =>
  post(sample, oldStyleHeaders(secret, now, sample)),
);

await check("valid signature", 200, 1, () =>
  post(sample, signedHeaders(secret, now, webhook, sample)),
);
// What a retry looks like: the sender did not get our answer and sends the
// same event again, freshly signed. It is accepted, and not emailed twice.
await check("the same event again (a retry)", 200, 0, () =>
  post(sample, signedHeaders(secret, nowSeconds(), webhook, sample)),
);
await check("and a third time, byte for byte (a replay)", 200, 0, () =>
  post(sample, signedHeaders(secret, now, webhook, sample)),
);

// Through the tunnel only: the gateway (n8n/Caddyfile) must pass that one
// POST and nothing else. n8n's editor, its login API and the editor's test
// webhooks share a port with the webhook inside n8n; none may be reachable
// from the internet. (Locally the port is n8n itself, so this is skipped.)
if (process.argv.includes("--tunnel")) {
  console.log("\nWhat the public address exposes\n");
  const probes = [
    ["GET", "/", "the n8n editor"],
    ["GET", "/rest/login", "the n8n login API"],
    ["POST", "/rest/login", "the n8n login API (POST)"],
    ["GET", WEBHOOK_PATH, "the webhook path with another method"],
    ["POST", "/webhook/some-other-workflow", "another webhook path"],
    ["POST", "/webhook-test/lendloop-loan-events", "the editor's test webhook"],
  ];
  for (const [method, path, what] of probes) {
    const response = await fetch(base + path, {
      method,
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    const ok = response.status === 404;
    results.push(ok);
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${what} (${method} ${path}): HTTP ${response.status}` +
        (ok ? "" : "  (expected HTTP 404)"),
    );
  }
}

// ---------------------------------------------------------------------------
// n8n -> Convex: the signed HTTP endpoints
// ---------------------------------------------------------------------------

const convexBase = (env.CONVEX_SITE_URL ?? "").replace(/\/+$/, "");
if (!convexBase) {
  fail("CONVEX_SITE_URL is missing from n8n/.env. Run `npm run n8n:setup`.");
}
console.log("\nConvex HTTP endpoints (the deployment in n8n/.env)\n");

function expectStatus(label, expected, actual, extra = "") {
  const ok = actual === expected;
  results.push(ok);
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${label}: HTTP ${actual}${extra}` +
      (ok ? "" : `  (expected HTTP ${expected})`),
  );
}
const convex = (path, method, headers, body) =>
  fetch(convexBase + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body }),
  });
/** Headers for a request to Convex, correctly signed for `target` right now. */
const forConvex = (target, body, key = env.CONVEX_HTTP_SECRET, at = nowSeconds()) =>
  signedHeaders(key, at, target, body);

const overdue = "/automation/overdue-loans";
const result = "/automation/reminder-result";
const errors = "/automation/workflow-error";

expectStatus("list overdue loans, unsigned", 401, (await convex(overdue, "POST", {})).status);
expectStatus(
  "list overdue loans, signed with the other direction's secret",
  401,
  (await convex(overdue, "POST", forConvex(POST(overdue), "", env.N8N_WEBHOOK_SECRET))).status,
);
expectStatus(
  "list overdue loans, timestamp six minutes old",
  401,
  (
    await convex(
      overdue,
      "POST",
      forConvex(POST(overdue), "", env.CONVEX_HTTP_SECRET, nowSeconds() - 360),
    )
  ).status,
);
// The endpoint writes, so it is a POST. A GET, even correctly signed as a
// GET, finds no endpoint.
expectStatus(
  "list overdue loans with a GET, correctly signed",
  404,
  (await convex(overdue, "GET", forConvex({ method: "GET", path: overdue }, ""))).status,
);
{
  const response = await convex(overdue, "POST", forConvex(POST(overdue), ""));
  let extra = "";
  if (response.status === 200) {
    const { reminderDate, loans } = await response.json();
    extra = `, ${loans.length} overdue loan(s) to remind on ${reminderDate}`;
  }
  expectStatus("list overdue loans, correctly signed", 200, response.status, extra);
}

// A result for a loan that does not exist: the signature is accepted, the
// content is refused, and nothing is recorded.
const bogus = JSON.stringify({
  loanId: "smoke-test-not-a-loan",
  reminderDate: new Date().toISOString().slice(0, 10),
  status: "sent",
});
expectStatus("report a result, unsigned", 401, (await convex(result, "POST", {}, bogus)).status);
expectStatus(
  "report a result, body changed after signing",
  401,
  (
    await convex(
      result,
      "POST",
      forConvex(POST(result), bogus),
      bogus.replace("sent", "failed"),
    )
  ).status,
);
expectStatus(
  "report a result for a loan that does not exist, correctly signed",
  404,
  (await convex(result, "POST", forConvex(POST(result), bogus), bogus)).status,
);

// A failed-run report that is signed but malformed: the signature is
// accepted, the content is refused, and nothing is recorded.
const badReport = JSON.stringify({ workflowId: "smoke:test" });
expectStatus("report a failed run, unsigned", 401, (await convex(errors, "POST", {}, badReport)).status);
expectStatus(
  "report a failed run, signed with the other direction's secret",
  401,
  (
    await convex(
      errors,
      "POST",
      forConvex(POST(errors), badReport, env.N8N_WEBHOOK_SECRET),
      badReport,
    )
  ).status,
);
expectStatus(
  "report a failed run, correctly signed but malformed",
  400,
  (await convex(errors, "POST", forConvex(POST(errors), badReport), badReport)).status,
);
// A complete report whose event id is not a notification's id (here, a
// reminder's key): refused as a whole, so again nothing is recorded.
const wrongEvent = JSON.stringify({
  workflowId: "smoketest",
  workflowName: "Smoke test",
  executionId: "1",
  node: "Smoke test",
  eventId: "reminder:smoke-test-not-a-loan:2026-01-01",
});
expectStatus(
  "report a failed run naming something that is not a notification, correctly signed",
  400,
  (await convex(errors, "POST", forConvex(POST(errors), wrongEvent), wrongEvent)).status,
);

// The signature names the endpoint: a correctly signed request is refused
// everywhere except where it was addressed. The first line of each pair
// shows the request is good where it belongs (it gets past the signature
// check and is answered on its content); the others replay those very
// headers somewhere else.
{
  const headers = forConvex(POST(result), bogus);
  expectStatus(
    "a reminder result, where it was signed for (signature accepted, loan unknown)",
    404,
    (await convex(result, "POST", headers, bogus)).status,
  );
  expectStatus(
    "the same signed request replayed to the failed-run endpoint",
    401,
    (await convex(errors, "POST", headers, bogus)).status,
  );
  expectStatus(
    "the same signed request replayed to the overdue-loans endpoint",
    401,
    (await convex(overdue, "POST", headers, bogus)).status,
  );
}
{
  const headers = forConvex(POST(errors), badReport);
  expectStatus(
    "a failed-run report replayed to the reminder-result endpoint",
    401,
    (await convex(result, "POST", headers, badReport)).status,
  );
}
{
  // The list request has no body; it is bound to its endpoint all the same.
  const headers = forConvex(POST(overdue), "");
  expectStatus(
    "the list request (no body) replayed to the reminder-result endpoint",
    401,
    (await convex(result, "POST", headers)).status,
  );
}
expectStatus(
  "signed the old way, without method and path",
  401,
  (
    await convex(
      result,
      "POST",
      oldStyleHeaders(env.CONVEX_HTTP_SECRET, nowSeconds(), bogus),
      bogus,
    )
  ).status,
);
expectStatus(
  "correctly signed, with a query string added",
  401,
  (await convex(`${result}?status=failed`, "POST", forConvex(POST(result), bogus), bogus)).status,
);

if (results.includes(false)) {
  fail("Smoke test FAILED.");
}
console.log(`\nAll checks passed. The email is in the mock inbox: ${MAILPIT}`);
