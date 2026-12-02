// Runs vitest. Use via `npm test` (extra args are passed through, e.g.
// `npm test -- convex/tools.test.ts` or `npm test -- --watch`).
//
// Why not call vitest directly: on Windows, a shell whose working directory
// has a lowercase drive letter (c:\... instead of C:\..., which some VS Code
// terminals produce) makes vitest load its own runner twice under two paths,
// and every test file then fails with
//   "Cannot read properties of undefined (reading 'config')".
// Starting vitest from a normalized path avoids that. Elsewhere this is a
// plain pass-through.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const normalizeDrive = (p) => p.replace(/^[a-z]:/, (drive) => drive.toUpperCase());

const root = normalizeDrive(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
);
const vitest = path.join(root, "node_modules", "vitest", "vitest.mjs");
const args = process.argv.slice(2);

const result = spawnSync(
  process.execPath,
  [vitest, ...(args.length > 0 ? args : ["run"])],
  { cwd: root, stdio: "inherit" },
);
process.exit(result.status ?? 1);
