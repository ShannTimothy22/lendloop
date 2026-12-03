// npm run n8n:connect
//
// Convex runs in the cloud; n8n runs on this machine. The tunnel container
// gives n8n's webhook a public https address, but a different random one on
// every start. This script:
//
//   1. waits until n8n has finished starting and its workflow answers,
//   2. reads the current public address from the tunnel,
//   3. waits until the workflow also answers through that address,
//   4. stores the address on the Convex deployment as N8N_WEBHOOK_URL,
//   5. asks Convex to send one signed test notification through it.
//
// Run it after every `docker compose up` (the address changes on restart).
// It is safe to run immediately: it waits for whatever is not ready yet.
import { WEBHOOK_PATH, convex, fail } from "./n8n-lib.mjs";

const LOCAL_WEBHOOK = `http://localhost:5678${WEBHOOK_PATH}`;
const TUNNEL_INFO = "http://localhost:2000/quicktunnel";

/** n8n needs about 30 seconds to start, and about a minute the first time. */
const N8N_TIMEOUT_SECONDS = 240;
const TUNNEL_TIMEOUT_SECONDS = 90;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * "Ready" means the workflow itself answers, not merely that a port is open:
 * an unsigned POST to the webhook must come back as 401, which only the
 * published workflow's signature check produces. Until then the answer is a
 * refused connection (n8n not listening yet), 404 (n8n is up but the workflow
 * is not published yet) or 502 (through the gateway, n8n still starting).
 *
 * Returns the last thing that was seen, for the error message.
 */
async function waitForWorkflow(url, timeoutSeconds, label) {
  const started = Date.now();
  let last = "no answer";
  let announced = false;
  while ((Date.now() - started) / 1000 < timeoutSeconds) {
    try {
      const response = await fetch(url, { method: "POST", body: "{}" });
      if (response.status === 401) {
        if (announced) process.stdout.write("\n");
        return null;
      }
      last = `HTTP ${response.status}`;
    } catch {
      last = "connection refused";
    }
    if (!announced) {
      process.stdout.write(`Waiting for ${label} (up to ${timeoutSeconds}s) `);
      announced = true;
    }
    process.stdout.write(".");
    await sleep(3000);
  }
  if (announced) process.stdout.write("\n");
  return last;
}

async function tunnelHostname() {
  // The tunnel needs a few seconds after starting before it has a name.
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const response = await fetch(TUNNEL_INFO);
      const { hostname } = await response.json();
      if (hostname) return hostname;
    } catch {
      // not up yet
    }
    await sleep(1000);
  }
  fail(
    "Could not read the tunnel address from http://localhost:2000.\n" +
      "Is the stack running? Start it with: docker compose up -d",
  );
}

// 1. n8n itself.
const localProblem = await waitForWorkflow(
  LOCAL_WEBHOOK,
  N8N_TIMEOUT_SECONDS,
  "n8n to finish starting",
);
if (localProblem !== null) {
  fail(
    `n8n was not ready after ${N8N_TIMEOUT_SECONDS} seconds (last answer: ${localProblem}).\n` +
      "  - Is the stack running?        docker compose ps\n" +
      "  - What is n8n doing?           docker compose logs n8n --tail 40\n" +
      "  - Not started yet?             docker compose up -d\n" +
      "Nothing was changed on the Convex deployment.",
  );
}
console.log("n8n is up and the workflow is answering.");

// 2 and 3. The public address.
const hostname = await tunnelHostname();
const url = `https://${hostname}${WEBHOOK_PATH}`;
console.log(`Tunnel address: ${url}`);
const tunnelProblem = await waitForWorkflow(
  url,
  TUNNEL_TIMEOUT_SECONDS,
  "the tunnel address to become reachable",
);
if (tunnelProblem !== null) {
  fail(
    `The workflow did not answer through the tunnel after ${TUNNEL_TIMEOUT_SECONDS} seconds (last answer: ${tunnelProblem}).\n` +
      "  - Restart the tunnel and gateway:  docker compose restart gateway tunnel\n" +
      "  - Then run this command again.\n" +
      "Nothing was changed on the Convex deployment.",
  );
}

// 4. Only now is Convex pointed at it.
convex(["env", "set", "N8N_WEBHOOK_URL", url], { capture: true });
console.log("Set N8N_WEBHOOK_URL on the Convex deployment.\n");

// 5. The real thing, end to end.
console.log("Asking Convex to send a signed test notification...");
const output = convex(["run", "notifications:ping"], { capture: true });
let result;
try {
  result = JSON.parse(output);
} catch {
  fail(`Unexpected answer from notifications:ping:\n${output}`);
}
if (!result.ok) {
  fail(`Connection test FAILED: ${result.detail}`);
}
console.log(`Connection test passed: ${result.detail}`);
console.log(
  "A test email (to tester@lendloop.invalid) is in the mock inbox: http://localhost:8025",
);
