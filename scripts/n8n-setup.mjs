// npm run n8n:setup
//
// Creates the two signing secrets and puts each on both sides that need it:
// in n8n/.env (read by the n8n container) and on the Convex deployment. Doing
// both in one step is what keeps them equal. The values are never printed.
//
// Safe to run again: existing secrets in n8n/.env are kept and simply pushed
// to Convex again. Delete n8n/.env first if you want new ones.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { N8N_ENV_FILE, ROOT, convex, readN8nEnv } from "./n8n-lib.mjs";

const SECRETS = ["N8N_WEBHOOK_SECRET", "CONVEX_HTTP_SECRET"];

if (!existsSync(N8N_ENV_FILE)) {
  let template = readFileSync(resolve(ROOT, "n8n", ".env.example"), "utf8");
  for (const name of SECRETS) {
    // 32 random bytes from the OS, hex encoded: 64 characters, 256 bits.
    template = template.replace(
      new RegExp(`^${name}=.*$`, "m"),
      `${name}=${randomBytes(32).toString("hex")}`,
    );
  }
  writeFileSync(N8N_ENV_FILE, template, { mode: 0o600 });
  console.log("Created n8n/.env with two new random secrets.");
} else {
  console.log("n8n/.env already exists; keeping its secrets.");
}

const env = readN8nEnv();
for (const name of SECRETS) {
  if (!env[name] || env[name].length < 32) {
    console.error(`${name} in n8n/.env is empty or shorter than 32 characters.`);
    process.exit(1);
  }
}
if (env.N8N_WEBHOOK_SECRET === env.CONVEX_HTTP_SECRET) {
  console.error("The two secrets in n8n/.env must be different.");
  process.exit(1);
}

for (const name of SECRETS) {
  convex(["env", "set", name, env[name]], { capture: true });
  console.log(`Set ${name} on the Convex deployment.`);
}

console.log(`
Next:
  docker compose up -d      start n8n, the mock inbox and the tunnel
  npm run n8n:connect       point Convex at the tunnel and test the connection
`);
