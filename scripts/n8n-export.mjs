// npm run n8n:export
//
// Writes the workflows that are in the running n8n back into n8n/workflows/,
// so an edit made in the editor can be committed. It keeps only what defines
// a workflow and drops everything that describes this particular n8n
// instance or a past run:
//
//   pinData      sample data captured from real executions. This is the one
//                place an export can carry real names and email addresses.
//   staticData   state a workflow saved between runs.
//   meta, shared, versionId, ...  instance ids, the owner's account, history.
//
// Credentials are never part of a workflow export: a node only refers to a
// credential by id and name. n8n/workflows.test.ts checks the result.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, fail } from "./n8n-lib.mjs";

/** n8n workflow id -> file in n8n/workflows/. */
const WORKFLOWS = {
  lendloopRequestNotif1: "request-notification.json",
  lendloopOverdueRemind1: "overdue-reminders.json",
  lendloopErrorReport01: "error-report.json",
};

/** The fields that define a workflow, in the order they are written. */
const KEEP = ["id", "name", "active", "nodes", "connections", "settings"];

const result = spawnSync(
  "docker",
  ["compose", "exec", "-T", "n8n", "n8n", "export:workflow", "--all"],
  { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (result.status !== 0) {
  fail(`Could not export from n8n. Is the stack running?\n${result.stderr}`);
}
// The CLI prints log lines before the JSON; the export is the array.
const start = result.stdout.indexOf("[");
const exported = JSON.parse(result.stdout.slice(start));

for (const [id, file] of Object.entries(WORKFLOWS)) {
  const workflow = exported.find((candidate) => candidate.id === id);
  if (!workflow) {
    fail(`Workflow ${id} is not in the running n8n.`);
  }
  const clean = Object.fromEntries(
    KEEP.filter((key) => key in workflow).map((key) => [key, workflow[key]]),
  );
  // The file is imported as a draft and published by n8n/start.sh.
  clean.active = false;
  clean.pinData = {};
  writeFileSync(
    resolve(ROOT, "n8n", "workflows", file),
    JSON.stringify(clean, null, 2) + "\n",
  );
  console.log(`Wrote n8n/workflows/${file}`);
}
console.log("\nRun `npm test` to check the exports for secrets before committing.");
