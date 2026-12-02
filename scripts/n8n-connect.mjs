// npm run n8n:connect
//
// Convex runs in the cloud; n8n runs on this machine. The tunnel container
// gives n8n's webhook a public https address, but a different random one on
// every start. This reads the current address from the tunnel, stores it on
// the Convex deployment as N8N_WEBHOOK_URL, and then asks Convex to send one
// signed test notification through it.
//
// Run it after every `docker compose up` (the address changes on restart).
import { WEBHOOK_PATH, convex, fail } from "./n8n-lib.mjs";

const TUNNEL_INFO = "http://localhost:2000/quicktunnel";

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
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  fail(
    "Could not read the tunnel address. Is the stack running? (docker compose up -d)",
  );
}

async function waitUntilReachable(url) {
  // A new tunnel name takes a moment to resolve. The gateway answers a GET on
  // the webhook path with 404; any answer at all means the path works.
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      await fetch(url, { method: "GET" });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  fail(`The tunnel address ${url} did not become reachable.`);
}

const hostname = await tunnelHostname();
const url = `https://${hostname}${WEBHOOK_PATH}`;
console.log(`Tunnel address: ${url}`);
await waitUntilReachable(url);

convex(["env", "set", "N8N_WEBHOOK_URL", url], { capture: true });
console.log("Set N8N_WEBHOOK_URL on the Convex deployment.\n");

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
