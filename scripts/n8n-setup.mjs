// npm run n8n:setup
//
// Prepares the settings both sides of the n8n integration need:
//
//   - the two signing secrets, each put in n8n/.env (read by the n8n
//     container) AND on the Convex deployment. Doing both in one step is what
//     keeps them equal. The values are never printed.
//   - CONVEX_SITE_URL in n8n/.env: the address of this deployment's HTTP
//     endpoints, which n8n calls. It is asked from the deployment itself.
//
// Safe to run again: existing secrets in n8n/.env are kept and pushed to
// Convex again, and missing settings are added. Delete n8n/.env first if you
// want new secrets. After a change, apply it with `docker compose up -d`.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { N8N_ENV_FILE, ROOT, convex, fail, readN8nEnv } from "./n8n-lib.mjs";

const SECRETS = ["N8N_WEBHOOK_SECRET", "CONVEX_HTTP_SECRET"];

/** Sets NAME=value in the text of an env file, adding the line if needed. */
function withSetting(text, name, value) {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  return pattern.test(text)
    ? text.replace(pattern, line)
    : `${text.replace(/\n*$/, "\n")}${line}\n`;
}

const isNew = !existsSync(N8N_ENV_FILE);
let text = isNew
  ? readFileSync(resolve(ROOT, "n8n", ".env.example"), "utf8")
  : readFileSync(N8N_ENV_FILE, "utf8");
const current = isNew ? {} : readN8nEnv();

for (const name of SECRETS) {
  if (!current[name]) {
    // 32 random bytes from the OS, hex encoded: 64 characters, 256 bits.
    text = withSetting(text, name, randomBytes(32).toString("hex"));
    console.log(`Generated ${name}.`);
  }
}

// The deployment's own answer, e.g. https://<name>.convex.site
const siteUrl = JSON.parse(convex(["run", "setup:siteUrl"], { capture: true }));
if (typeof siteUrl !== "string" || !siteUrl.startsWith("https://")) {
  fail("Could not read the deployment's HTTP address (setup:siteUrl).");
}
text = withSetting(text, "CONVEX_SITE_URL", siteUrl);

writeFileSync(N8N_ENV_FILE, text, { mode: 0o600 });
console.log(`${isNew ? "Created" : "Updated"} n8n/.env.`);

const env = readN8nEnv();
for (const name of SECRETS) {
  if (!env[name] || env[name].length < 32) {
    fail(`${name} in n8n/.env is empty or shorter than 32 characters.`);
  }
}
if (env.N8N_WEBHOOK_SECRET === env.CONVEX_HTTP_SECRET) {
  fail("The two secrets in n8n/.env must be different.");
}

for (const name of SECRETS) {
  convex(["env", "set", name, env[name]], { capture: true });
  console.log(`Set ${name} on the Convex deployment.`);
}

console.log(`
Next:
  docker compose up -d      start n8n, the mock inbox and the tunnel
                            (also applies a changed n8n/.env)
  npm run n8n:connect       point Convex at the tunnel and test the connection
`);
