@AGENTS.md

# LendLoop — take-home assignment (Fluence International, Full-Stack Developer)

This repo is my take-home submission. The reviewers grade: code structure and clarity, security-minded thinking,
UX and practicality, n8n integration design / reliability / error handling, and documentation and reasoning.
I will walk them through it in a technical interview, so explain non-obvious decisions to me as you build —
I need to be able to defend every security choice myself.

## Product

LendLoop: a neighborhood tool-lending board. Neighbors list tools they're willing to lend, request to borrow
from each other, and get automated notifications and reminders handled by n8n.

## Stack (required)

- Next.js (App Router), TypeScript, Tailwind — scaffolded with create-next-app, `src/` dir, `@/*` alias
- Clerk for auth (app created: Email + Google sign-in, "Consumer" type, no Organizations)
- Convex for data + backend logic. Clerk ↔ Convex via Clerk JWT: `convex/auth.config.ts` reads `CLERK_FRONTEND_API_URL`
  (issuer) and pins the audience to `convex`. That file was added during the security-guardrails setup (commit `bceb086`),
  it was not part of the initial project setup. What existed beforehand was only the dashboard side: the
  `CLERK_FRONTEND_API_URL` env var set in the Convex dashboard, and the Clerk Convex integration enabled (dev instance).
- n8n self-hosted via Docker (docker-compose in repo)
- Read the version-specific docs in `node_modules/` before writing framework code (Next 16, Clerk v7, Convex 1.x)

## Requirements

### Public page
- Name LendLoop, tagline e.g. "Borrow what you need. Lend what you don't."
- Read-only list of available tools — **name and category only, no owner details** — from Convex.
  The public query must return only those fields (don't fetch full docs and hide fields in the UI).
- "Sign in to lend or borrow" button wired to Clerk.

### Signed-in users can
- List a tool: name, category (power tools, garden, kitchen, camping, etc.), condition, short description.
- Request to borrow a tool for a date range.
- Approve or decline requests on their own tools.
- Mark a loan as returned.
- See: all tools with availability status, filterable by category; "My listings", "My requests",
  "Incoming requests" views. Nice, minimal layout.

### Roles (enforced in Convex functions, not only the UI)
- `admin`: remove any listing, view all loans, mark a lender as "Trusted Lender".
- `user`: create/edit/delete only their own listings; act only on requests involving their own tools or their
  own borrowing.
- Role lives in our Convex `users` table (not client-editable). Every query/mutation derives identity from
  `ctx.auth.getUserIdentity()` — never trust a userId passed from the client. Centralize checks in helpers
  (e.g. `requireUser`, `requireAdmin`, `requireToolOwner`).

### n8n automation (at least two workflows)
1. **Request notification**: when a borrow request is created or changes status, Convex calls an n8n Webhook.
   The workflow notifies the relevant user (email / Slack / Discord / logged mock is fine) using only the
   fields it needs (data minimization).
2. **Overdue reminders**: scheduled daily; fetches overdue loans from a Convex HTTP endpoint, sends a reminder
   to each borrower, writes the reminder status back to Convex.

Security & reliability requirements for the integration:
- Sign webhook payloads (HMAC with shared secret + timestamp to prevent replay) and verify signatures on the
  receiving side — in **both directions** (Convex → n8n and n8n → Convex HTTP endpoints).
- Secrets only in env vars and n8n credentials — never in code or in exported workflow JSON.
- Write-backs idempotent (idempotency key, e.g. loanId + reminder date) so retries don't duplicate records.
- Retries + an error workflow so failed runs are visible and never fail silently.
- Bonus: show recent automation activity per loan in the app ("Reminder sent 2 days ago").

## Deliverables
- GitHub repo with app source.
- Exported n8n workflow JSON files in the repo (e.g. `n8n/workflows/`), scrubbed of secrets.
- README: local setup (incl. docker-compose for n8n), env vars, architecture, security & data-minimization
  decisions.
- Short note on what I'd change to run this in production.

## Build order
1. Clerk + Convex wiring, schema (users, tools, loans, automationEvents), public page.
2. Convex functions with RBAC helpers.
3. Authenticated views + category filter.
4. docker-compose n8n + request-notification workflow with HMAC.
5. Daily overdue workflow + signed HTTP endpoint + idempotent write-back + error workflow.
6. Bonus automation activity on loans.
7. README, production notes, export workflows.

## Conventions
- Env vars documented in `.env.example`; real values in `.env.local` (gitignored) and the Convex dashboard.
- Commit in small, meaningful steps — the git history is part of what reviewers see.
