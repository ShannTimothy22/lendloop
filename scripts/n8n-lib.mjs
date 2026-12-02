// Shared by the n8n helper scripts. Nothing in here prints a secret.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const N8N_ENV_FILE = resolve(ROOT, "n8n", ".env");
export const WEBHOOK_PATH = "/webhook/lendloop-loan-events";

/** Parses n8n/.env. Values stay in memory; callers must not print them. */
export function readN8nEnv() {
  if (!existsSync(N8N_ENV_FILE)) {
    fail("n8n/.env does not exist yet. Run `npm run n8n:setup` first.");
  }
  const values = {};
  for (const line of readFileSync(N8N_ENV_FILE, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]] = match[2];
  }
  return values;
}

/**
 * Runs the Convex CLI that is installed in this project. It is started as
 * `node <cli>` with an argument array, not through a shell, so a secret passed
 * as an argument is never interpreted by a shell or written to its history.
 */
export function convex(args, { capture = false } = {}) {
  const cli = resolve(ROOT, "node_modules", "convex", "bin", "main.js");
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  if (result.status !== 0) {
    if (capture) process.stderr.write(result.stderr ?? "");
    fail(`\`convex ${args[0]} ${args[1] ?? ""}\` failed.`);
  }
  return capture ? result.stdout : "";
}

export function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}
