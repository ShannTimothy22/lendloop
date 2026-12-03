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
// signed one must be accepted. Those checks read the list of overdue loans
// (only its size is printed) and write nothing.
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
const sign = (key, timestamp, body) =>
  createHmac("sha256", key).update(`${timestamp}.${body}`).digest("hex");

async function post(body, headers) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
  return response.status;
}
const signedHeaders = (key, timestamp, body) => ({
  "x-lendloop-timestamp": String(timestamp),
  "x-lendloop-signature": sign(key, timestamp, body),
});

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

await check("valid signature", 200, 1, () =>
  post(sample, signedHeaders(secret, now, sample)),
);
// What a retry looks like: the sender did not get our answer and sends the
// same event again, freshly signed. It is accepted, and not emailed twice.
await check("the same event again (a retry)", 200, 0, () =>
  post(sample, signedHeaders(secret, nowSeconds(), sample)),
);
await check("and a third time, byte for byte (a replay)", 200, 0, () =>
  post(sample, signedHeaders(secret, now, sample)),
);
await check("wrong secret", 401, 0, () =>
  post(sample, signedHeaders("x".repeat(64), now, sample)),
);
await check("body changed after signing", 401, 0, () =>
  post(
    sample.replace("smoke@lendloop.invalid", "attacker@lendloop.invalid"),
    signedHeaders(secret, now, sample),
  ),
);
await check("timestamp six minutes old", 401, 0, () =>
  post(sample, signedHeaders(secret, now - 360, sample)),
);
await check("timestamp ten minutes ahead", 401, 0, () =>
  post(sample, signedHeaders(secret, now + 600, sample)),
);
await check("fresh timestamp on an old signature", 401, 0, () =>
  post(sample, {
    "x-lendloop-timestamp": String(now),
    "x-lendloop-signature": sign(secret, now - 3600, sample),
  }),
);
await check("no signature headers", 401, 0, () => post(sample, {}));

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

const overdue = "/automation/overdue-loans";
expectStatus("list overdue loans, unsigned", 401, (await convex(overdue, "POST", {})).status);
expectStatus(
  "list overdue loans, signed with the other direction's secret",
  401,
  (await convex(overdue, "POST", signedHeaders(env.N8N_WEBHOOK_SECRET, nowSeconds(), ""))).status,
);
expectStatus(
  "list overdue loans, timestamp six minutes old",
  401,
  (await convex(overdue, "POST", signedHeaders(env.CONVEX_HTTP_SECRET, nowSeconds() - 360, ""))).status,
);
// The endpoint writes, so it is a POST. A GET, even correctly signed, finds
// no endpoint.
expectStatus(
  "list overdue loans with a GET, correctly signed",
  404,
  (await convex(overdue, "GET", signedHeaders(env.CONVEX_HTTP_SECRET, nowSeconds(), ""))).status,
);
{
  const response = await convex(
    overdue,
    "POST",
    signedHeaders(env.CONVEX_HTTP_SECRET, nowSeconds(), ""),
  );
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
const result = "/automation/reminder-result";
expectStatus("report a result, unsigned", 401, (await convex(result, "POST", {}, bogus)).status);
expectStatus(
  "report a result, body changed after signing",
  401,
  (
    await convex(
      result,
      "POST",
      signedHeaders(env.CONVEX_HTTP_SECRET, nowSeconds(), bogus),
      bogus.replace("sent", "failed"),
    )
  ).status,
);
expectStatus(
  "report a result for a loan that does not exist, correctly signed",
  404,
  (await convex(result, "POST", signedHeaders(env.CONVEX_HTTP_SECRET, nowSeconds(), bogus), bogus))
    .status,
);

// A failed-run report that is signed but malformed: the signature is
// accepted, the content is refused, and nothing is recorded.
const badReport = JSON.stringify({ workflowId: "smoke:test" });
const errors = "/automation/workflow-error";
expectStatus("report a failed run, unsigned", 401, (await convex(errors, "POST", {}, badReport)).status);
expectStatus(
  "report a failed run, signed with the other direction's secret",
  401,
  (await convex(errors, "POST", signedHeaders(env.N8N_WEBHOOK_SECRET, nowSeconds(), badReport), badReport))
    .status,
);
expectStatus(
  "report a failed run, correctly signed but malformed",
  400,
  (await convex(errors, "POST", signedHeaders(env.CONVEX_HTTP_SECRET, nowSeconds(), badReport), badReport))
    .status,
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
  (await convex(errors, "POST", signedHeaders(env.CONVEX_HTTP_SECRET, nowSeconds(), wrongEvent), wrongEvent))
    .status,
);

if (results.includes(false)) {
  fail("Smoke test FAILED.");
}
console.log(`\nAll checks passed. The email is in the mock inbox: ${MAILPIT}`);
