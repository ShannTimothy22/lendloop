// npm run n8n:remind
//
// Runs the overdue-reminder workflow once, now, instead of waiting for its
// daily schedule. Useful for trying it out: make a loan overdue, run this,
// and look at the mock inbox and at the loan in the app.
//
// It runs the same nodes as the scheduled run. One difference: a run started
// by hand does not trigger the error workflow if it fails (n8n only does that
// for scheduled and webhook runs), so the result is printed here instead.
import { spawnSync } from "node:child_process";
import { ROOT, fail } from "./n8n-lib.mjs";

const result = spawnSync(
  "docker",
  [
    "compose",
    "exec",
    // The command-line run starts its own helper process; give it a port that
    // the running n8n is not already using.
    "-e",
    "N8N_RUNNERS_BROKER_PORT=5680",
    "-T",
    "n8n",
    "n8n",
    "execute",
    "--id=lendloopOverdueRemind1",
  ],
  { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

// n8n prints the whole execution, including the borrowers' names and email
// addresses. Only the outcome is shown here.
if (/"status":\s*"success"/.test(output)) {
  const reminders = (output.match(/"loanId"/g) ?? []).length;
  console.log(
    reminders === 0
      ? "Done. No overdue loans needed a reminder."
      : "Done. Reminders were processed; see the mock inbox: http://localhost:8025",
  );
} else {
  const reason = /Execution error:[\s=]*([^\n]+)/.exec(output)?.[1] ?? "see `docker compose logs n8n`";
  fail(`The reminder run failed: ${reason.trim()}\nIs the stack running? (docker compose up -d)`);
}
