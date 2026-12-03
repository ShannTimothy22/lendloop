# LendLoop

A neighborhood tool-lending board. Neighbors list tools they are willing to
lend, ask to borrow each other's for a range of days, and are told by email
when something happens to a request or when a tool is overdue.

Built with Next.js 16 (App Router), Clerk, Convex and a self-hosted n8n, as a
take-home assignment. This document covers setup, how it is built, the
security decisions with the tests that back them, and what is not done.

Built with Claude Code as a pair programmer. I directed the design, made the
product decisions, and tested every flow by hand.

**Contents:** [Features](#1-features) · [Quick start](#2-quick-start) ·
[Environment variables](#3-environment-variables) ·
[Architecture](#4-architecture) · [Security decisions](#5-security-decisions) ·
[Data minimization](#6-data-minimization) · [Reliability](#7-reliability) ·
[Testing](#8-testing) · [Known limits](#9-known-limits) ·
[For production](#10-what-i-would-change-for-production)

## Screenshots

**Browse.** Every listed tool with its availability and booked days,
filterable by category.

![The Browse page](docs/screenshots/browse.png)

**A notification in the mock inbox.** Sent by the real workflow from a signed
sample event (sample names). Emails are plain text on purpose.

![The new-request email in the mock inbox](docs/screenshots/email.png)

**Admin → Automation.** Two emails that failed at first and went out on a
later attempt, so nothing needs attention.

![The Automation section of the Admin page](docs/screenshots/admin-automation.png)

## 1. Features

| Brief | Where it is |
|---|---|
| Public page: name, tagline, read-only list of available tools (name and category only), sign-in button | `src/app/page.tsx`, query `tools.listPublic` |
| List a tool (name, category, condition, description); edit and delete your own | "My listings", `convex/tools.ts` |
| Request a tool for a date range | "Browse" (category filter, availability, booked days), `loans.request` |
| Approve or decline requests on your own tools | "Incoming", `loans.approve` / `loans.decline` |
| Mark a loan as returned | "Incoming", `loans.markReturned` (owner only, from the start date) |
| All tools with availability, filterable by category; My listings, My requests, Incoming | `src/app/(app)/` |
| Roles enforced in Convex: `admin` removes any listing, sees all loans, marks Trusted Lenders; `user` acts only on their own | `convex/functions.ts`, "Admin" page |
| n8n workflow 1: request notification through a signed webhook | `convex/notifications.ts`, `n8n/workflows/request-notification.json` |
| n8n workflow 2: daily overdue reminders with an idempotent write-back | `convex/reminders.ts`, `convex/http.ts`, `n8n/workflows/overdue-reminders.json` |
| HMAC with timestamp in both directions, secrets out of the repo, retries, error workflow | sections [5](#5-security-decisions) and [7](#7-reliability), `n8n/workflows/error-report.json` |
| Bonus: automation activity per loan | loan cards ("Overdue reminder sent to you 2 days ago") and Admin → Automation |

Added beyond the brief, because the flows needed them: cancelling a request
or an upcoming booking (and showing who cancelled), blocking new bookings
while a tool is overdue, one open request per person, tool and day, and nav
badges for new requests and answers.

## 2. Quick start

Every command below was run while writing this, with three exceptions that
need a new account or delete data: the first, interactive `npx convex dev`,
setting `CLERK_FRONTEND_API_URL`, and `docker compose down -v`. The steps in
the Clerk and Convex dashboards describe the setup this project was built
with.

### Prerequisites

- Node.js 24 and npm 11 (what this was built with; Next.js 16 needs Node
  20.9 or newer).
- Docker Desktop, for n8n (built with Docker 29 and Compose v5).
- A free [Clerk](https://clerk.com) account and a free
  [Convex](https://convex.dev) account.

### Install

```bash
git clone <this repo> lendloop
cd lendloop
npm ci
```

At this point, with no accounts and no configuration, `npm test` and
`npm run lint` already pass. `npm run build` needs `.env.local` (below).

### Clerk

1. Create an application with **Email** and **Google** sign-in.
2. Copy `.env.example` to `.env.local` and fill in
   `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` (Clerk → API
   keys).
3. Activate Clerk's **Convex integration**. It adds `aud: "convex"` to the
   session token, which `convex/auth.config.ts` requires, and shows the
   **Frontend API URL** needed in the Convex step. No JWT template is used.
4. **Sessions → Customize session token → Claims**: add the three claims
   below and save. Leave the existing `aud` claim alone.

   ```json
   {
     "name": "{{user.full_name}}",
     "email": "{{user.primary_email_address}}",
     "email_verified": "{{user.email_verified}}"
   }
   ```

   These are the only source of a user's name and email. The app never
   accepts either as input. Without `email_verified: true` no email is stored
   and that user gets no notifications (the header says so).
5. **Configure → User & authentication → "User model" tab**: turn on **First
   and last name** and tick **Require first and last name**. Without a name,
   `full_name` is empty and the person appears as "Neighbor".

### Convex

```bash
npx convex dev
```

On the first run this asks you to log in and create a project, and writes
`CONVEX_DEPLOYMENT` and `NEXT_PUBLIC_CONVEX_URL` to `.env.local`. It refuses
to deploy until the deployment knows which Clerk instance to trust, so set
that once (Convex dashboard → Settings → Environment Variables, or):

```bash
npx convex env set CLERK_FRONTEND_API_URL https://<your-clerk-frontend-api-url>
```

Leave `npx convex dev` running while you work (it redeploys on save), or use
`npx convex dev --once` to deploy once.

### Run the app

```bash
npm run dev
```

Open <http://localhost:3000>. The public page lists available tools; "Sign in
to lend or borrow" opens Clerk.

### n8n

Docker Desktop must be running.

```bash
npm run n8n:setup      # once: create the two signing secrets
docker compose up -d   # n8n, mock inbox, gateway, tunnel
npm run n8n:connect    # give Convex the tunnel address and test the connection
```

- `n8n:setup` generates two secrets, writes them to `n8n/.env` (gitignored)
  and to the Convex deployment, and never prints them. It is safe to run
  again: existing secrets are kept.
- `docker compose up -d` returns before n8n is ready (about 30 seconds, about
  a minute the very first time). You do not have to wait: `n8n:connect` waits
  up to four minutes for the workflow to answer, and changes nothing if it
  never does.
- `n8n:connect` ends with "Connection test passed" and a test email in the
  mock inbox. **Run it again after every `docker compose up` or restart**: the
  tunnel gets a new random address each time.

| What | Where |
|---|---|
| Mock inbox (Mailpit): every email the app sends | <http://localhost:8025> |
| n8n editor (asks you to create a local owner account on first visit; the workflows run without it) | <http://localhost:5678> |
| Workflow files, imported and published on every start | `n8n/workflows/` |

### The first admin

Everyone signs up as `user`. There is no screen or public function that
grants `admin`; it takes deploy access. Sign in once, then:

```bash
npx convex data users     # find your row and copy its _id
npx convex run users:setRole '{"userId":"<_id>","role":"admin"}'
```

In PowerShell the inner quotes need escaping:
`npx convex run users:setRole '{\"userId\":\"<_id>\",\"role\":\"admin\"}'`.
Reload the app and "Admin" appears in the navigation.

### Walkthrough with two accounts

Use two browsers (or one normal and one private window), signed in as A and B.

1. **A** → My listings → "List a tool". It appears on the public page and on
   B's Browse.
2. **B** → Browse → request it for today. The mock inbox gets "New request"
   for A, and A's Incoming shows a badge.
3. **A** → Incoming → approve. B gets "Approved"; the tool shows as booked.
4. **A** → Incoming → mark it returned (possible from the start date). B gets
   "Returned"; the tool is available again.
5. Try the refusals: B cannot approve their own request, cannot request the
   same days twice, and has no Admin page. As an admin, mark A a Trusted
   Lender (Admin → People) or remove a listing (Admin → Listings).
6. **Overdue reminder:** approve another request, then in the Convex
   dashboard (Data → `loans`) set its `startDate` and `endDate` at least two
   days in the past, and run `npm run n8n:remind`. B gets "please return", and
   both loan cards say the reminder went out. Run it again: no second email.
7. **A failure:** `docker compose stop mailpit`, then do something that sends
   an email (as A, mark the overdue loan returned) and look at Admin →
   Automation → "Needs attention". `docker compose start mailpit` within two
   minutes and they leave "Needs attention"; in "History" they now read
   "Delivered on retry".

### Smoke scripts and other commands

```bash
npm run n8n:smoke              # live checks against the local n8n and your Convex deployment
npm run n8n:smoke -- --tunnel  # the same through the public address, plus what that address exposes
npm run n8n:remind             # run the overdue-reminder workflow now instead of at 08:00 UTC
npx convex run notifications:ping   # repeat the connection test
npm run n8n:export             # write workflows edited in the n8n editor back to n8n/workflows/
docker compose down            # stop the stack (add -v to also delete n8n's data)
```

`n8n:smoke` sends one valid signed event (one email), the same event twice
more (no second email), and ten requests that must each get `401`: wrong
secret, altered body, stale or future timestamp, missing headers, a valid
signature made for another path or method, and the old signature scheme. It
then checks the Convex endpoints the same way, including a correctly signed
request replayed to a different endpoint. The one valid call it makes to
Convex is the overdue list, so the only thing it can write is what that call
always writes: a "skipped" record for an overdue borrower with no verified
email.

## 3. Environment variables

| Variable | Lives in | Set by | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `.env.local` | you | Clerk key for the browser (public by design) |
| `CLERK_SECRET_KEY` | `.env.local` | you | Clerk key for the Next.js server (`src/proxy.ts`) |
| `CONVEX_DEPLOYMENT` | `.env.local` | `npx convex dev` | Which deployment the Convex CLI talks to |
| `NEXT_PUBLIC_CONVEX_URL` | `.env.local` | `npx convex dev` | Address the browser connects to (public by design) |
| `CLERK_FRONTEND_API_URL` | Convex deployment | you, once | The JWT issuer Convex trusts (`convex/auth.config.ts`) |
| `N8N_WEBHOOK_SECRET` | Convex deployment and `n8n/.env` | `npm run n8n:setup` | HMAC secret for Convex → n8n |
| `CONVEX_HTTP_SECRET` | Convex deployment and `n8n/.env` | `npm run n8n:setup` | HMAC secret for n8n → Convex |
| `N8N_WEBHOOK_URL` | Convex deployment | `npm run n8n:connect` | Where notifications are posted (the tunnel address) |
| `CONVEX_SITE_URL` | `n8n/.env` | `npm run n8n:setup` | Where n8n calls Convex's HTTP endpoints. Not a secret. Convex also provides it to its own functions as a built-in. |

`.env.example` and `n8n/.env.example` list the same names with no values.
`.env.local` and `n8n/.env` are gitignored. The remaining n8n settings in
`docker-compose.yml` are fixed, non-secret options. If `N8N_WEBHOOK_URL` or
`N8N_WEBHOOK_SECRET` is unset, the app works and each notification is
recorded as skipped (`NOT_CONFIGURED`).

## 4. Architecture

```mermaid
flowchart TB
  B["Browser<br/>Next.js app"]
  C["Clerk<br/>sign-in, session token"]
  subgraph CX["Convex (cloud)"]
    F["Queries and mutations<br/>auth wrappers, loan state machine"]
    D[("users, tools, loans,<br/>automationEvents")]
    H["HTTP endpoints<br/>signature checked first"]
    F --- D
    D --- H
  end
  subgraph DK["docker compose (local)"]
    T["Tunnel<br/>cloudflared"]
    G["Gateway<br/>Caddy, one POST path"]
    N["n8n<br/>3 workflows"]
    M["Mock inbox<br/>Mailpit"]
    T --> G --> N
    N -->|SMTP| M
  end
  B -->|sign in| C
  B -->|"live queries<br/>+ Clerk JWT"| F
  C -.->|"public keys to<br/>verify the JWT"| F
  F -->|"signed POST:<br/>loan event"| T
  N -->|"signed POST: overdue list,<br/>results, failed runs"| H
```

- **Next.js** only renders. It holds no business rules and no API routes;
  `src/proxy.ts` lets Clerk keep the session and blocks nothing. All data
  access goes from the browser to Convex.
- **Convex** is the backend and the only place rules are enforced. Every
  function is defined through a wrapper in `convex/functions.ts` that states
  its access level.
- **n8n** sends email and nothing else. It has no database access; it sees
  only what Convex puts in a signed request, and can change only what three
  signed endpoints allow.

The three workflows:

1. **Request notification.** A loan is created or changes status → Convex
   posts a signed event → n8n verifies it, drops repeats, emails the party
   who did not act.
2. **Overdue reminders.** Daily at 08:00 UTC (or `npm run n8n:remind`) → n8n
   asks Convex for today's overdue loans → emails each borrower → reports
   `sent` or `failed` per loan.
3. **Report failed runs.** The error workflow of the other two → tells Convex
   which workflow, node and execution failed.

A loan is a state machine. Nothing leads out of the three final states.

```mermaid
stateDiagram-v2
  [*] --> requested: borrower asks
  requested --> approved: owner approves
  requested --> declined: owner declines
  requested --> cancelled: borrower withdraws, or admin removes the listing
  approved --> returned: owner marks returned, from the start date
  approved --> cancelled: borrower or owner, before the start date
  declined --> [*]
  cancelled --> [*]
  returned --> [*]
```

## 5. Security decisions

Each item names the file that enforces it and the test that fails if it
stops holding.

**Identity comes from `ctx.auth` only.** No function takes the caller's user
id, name, email or role as an argument; the caller is looked up from the
verified JWT. Enforced in `convex/functions.ts` (`requireIdentity`,
`requireUser`); `users.store` takes no arguments at all. Tests:
`users.test.ts` ("authentication is required", "passing { role: 'admin' } is
rejected and creates nothing"), `cancelledBy.test.ts` ("the caller cannot
choose what is recorded").

**One way to define a function, and a lint rule that keeps it so.**
`convex/functions.ts` is the only file allowed to import Convex's raw
`query`, `mutation`, `action` and `httpAction`; everything else must pick
`publicQuery`, `userQuery`, `adminMutation`, `signedHttpAction` and so on, so
the access level is in the name. Enforced by `eslint.config.mjs`
(`no-restricted-imports`). Tests: `npm run lint`; `edgeCases.test.ts` ("this
is the complete list of functions a client can call"); `http.test.ts` ("every
HTTP route is behind the signature check").

**Roles live in the database and are read on every call.** `users.role` is
set to `user` on creation, never written from arguments, and changed only by
the internal `users.setRole`, which needs deploy access. `requireAdmin` reads
the row each time, so a demotion applies to the next request. Tests:
`edgeCases.test.ts` sections 6 ("roles can only be changed with deploy
access") and 7 ("demotion takes effect on the very next call").

**The loan state machine has one writer.** The legal transitions are a table
in `convex/loanStatus.ts`, and `transitionLoan` is the only code that changes
a loan's status. Who may make a change is checked before it
(`requireLoanOwner`, `requireLoanParty`); admins get no lending powers.
Tests: `loanStatus.test.ts` (all 25 from/to pairs, and "patch/replace of
loans happens only in loanStatus.ts"), `loans.test.ts` ("who may change a
loan"), `edgeCases.test.ts` sections 12 and 13 (two answers at once).

**HMAC in both directions, bound to the request, with a replay window.**
`signature = HMAC-SHA256(secret, timestamp.method.path.body)`, compared in
constant time. So the signature covers the timestamp, the method, the path
and the exact body; a request captured on its way to one endpoint is refused
at every other, and anything older than five minutes (or more than one
minute ahead) is refused. Each direction has its own secret. The receiver
uses the method and path it was actually called at, never a value from the
request. Query strings are refused, because they would travel outside the
signature. Enforced in `convex/hmac.ts`, `signedHttpAction` in
`convex/functions.ts`, and the "Verify signature and timestamp" node of
workflow 1. Tests: `hmac.test.ts`, `http.test.ts` ("a valid signature
replayed to another endpoint is refused", "a query string is refused"),
`n8n/signing.test.ts` (runs both implementations against each other), and
`npm run n8n:smoke` against the live stack.

**Write-backs are idempotent.** Every automation record has a key
(`loan:<id>:<event>`, `reminder:<id>:<date>`, `error:<workflow>:<execution>`)
and one writer, `recordAutomationEvent` in `convex/automationEvents.ts`,
which updates the row for a key instead of adding one. A retried report is
the same record; "sent" never turns back into "failed". The same event id
lets workflow 1 skip an event it already emailed. This is also what makes the
one replay the signature cannot stop (same request, same endpoint, within
five minutes) harmless. Tests: `http.test.ts` ("is idempotent: the same
result sent twice creates one record"), `notifications.test.ts` ("recording
is idempotent", "each event has an id the receiver can use to drop
duplicates").

**Email only to an address Clerk has verified.** `users.store` keeps the
email only when the token says `email_verified` is exactly `true`. No
verified email means no message: the notification is recorded as skipped
(`NO_VERIFIED_EMAIL`), and an overdue borrower without one is never sent to
n8n. Enforced in `convex/users.ts`, `convex/notifications.ts` (`prepare`),
`convex/reminders.ts`. Tests: `users.test.ts` ("users.store keeps the email
only when Clerk says it is verified"), `notifications.test.ts` and
`http.test.ts` (the "no verified email" cases).

**Errors do not reveal what exists.** Someone who is not part of a loan gets
`NOT_FOUND` for a real loan id, the same as for a made-up one; only the
borrower, the owner and admins get a specific refusal. Every bad signature
gets the same `401` whichever check failed. Enforced in `loadVisibleLoan` and
`signedHttpAction` (`convex/functions.ts`). Tests: `loanVisibility.test.ts`,
`edgeCases.test.ts` section 5, `http.test.ts` ("each one gets the same 401
and nothing is read out or written").

**The tunnel exposes one path.** Every published port is bound to
`127.0.0.1`. The tunnel points at a gateway, not at n8n, and the gateway
forwards only `POST /webhook/lendloop-loan-events` (64 KB at most) and answers
`404` to everything else, so n8n's editor and login are not on the internet.
Getting through proves nothing; the workflow still verifies the signature.
Enforced in `n8n/Caddyfile` and `docker-compose.yml`. Tests:
`n8n/workflows.test.ts` ("the gateway lets through one method on one path",
"publishes ports on localhost only"), and `npm run n8n:smoke -- --tunnel`,
which probes the public address.

**Secrets are not in the repo.** They exist in `n8n/.env` and on the Convex
deployment; workflows read them by name. `n8n/workflows.test.ts` fails if any
file under `n8n/` or `docker-compose.yml` contains a secret-looking value, a
captured email address or a machine-specific URL.

Smaller ones: user text is stored and shown as plain text and emails are
plain text (`edgeCases.test.ts` sections 1 and 2); the Convex webhook URL
must be https and is never followed through a redirect
(`notifications.test.ts`, "configuration fails closed" and "a redirect is not
followed and counts as a failure").

## 6. Data minimization

Every query has a `returns` validator and builds its result field by field,
so adding a field to what leaves the database takes a deliberate edit.

| What | Contains | Left out on purpose |
|---|---|---|
| `tools.listPublic` (no sign-in) | tool name, category | owner, description, condition, ids, anything about loans; booked tools are omitted |
| `tools.list` (signed in) | tool fields, owner's display name and trusted badge, `isMine`, booked date ranges, your own open requests | owner id and email, who booked |
| `loans.myRequests` / `loans.incoming` | tool name, the other party's display name, dates, status, who cancelled (a role), your activity lines | user ids, emails, other borrowers |
| `loans.listAll`, `users.listForAdmin` (admin) | names, dates, status; user id, role, trusted badge, tool count | emails, token identifiers |
| `users.me` | your own name, email, role, trusted badge | token identifier |
| Activity on a loan | event type, status, time; a reason only if it is about your own account | names, emails, ids; the other party's reasons; technical codes (admin only) |
| Admin → Automation | event, status, reason code, tool and dates of the loan, where a failed run is in n8n | names, emails, ids of people or loans |
| Webhook to n8n (workflow 1) | event id, event, loan id, tool name, dates, recipient's name and email, who acted (role and display name) | user ids, the acting person's email, tool description, an admin's name |
| Overdue list to n8n (workflow 2) | reminder date, and per loan: loan id, tool name, due date, borrower's name and email, owner's name | user ids, owner's email, start date; borrowers without a verified email are not listed at all |
| Reports from n8n | loan id, date, `sent`/`failed`, a fixed reason code; for a failed run: workflow, node, execution id, event id | the error message, which can quote an address |
| `automationEvents` table | type, status, reason code, key, timestamps | the payload, names, emails |
| Emails (plain text) | a greeting with the recipient's name, the tool name, the dates or due date, the other party's display name | everything else; the emails contain no links |

Tests: `queries.test.ts` (exact field lists per query, and "no query returns
another user's email"), `notifications.test.ts` ("a new request posts exactly
the minimal payload"), `http.test.ts` ("returns each overdue loan with
exactly the fields a reminder needs"), `activity.test.ts`,
`n8n/errorReport.test.ts` ("a mail server's error text never leaves n8n").

## 7. Reliability

**A notification can never undo a loan action.** The mutation only queues the
delivery, in the same transaction as the change; sending happens afterwards
in a separate action (`convex/notifications.ts`).

**Retries, in layers.**

- Convex → n8n: up to 4 attempts, 5 s, 30 s and 120 s apart, on a network
  error, a timeout, `5xx`, `408` or `429`. Other `4xx` answers are not
  retried (a rejected signature will not improve). Each attempt is signed
  again.
- Inside n8n: the email nodes try 3 times; calls to Convex try 3 to 5 times,
  5 s apart.
- A retry cannot send a second email: the event id is remembered by workflow
  1 after the email went out, and Convex records by key.

**Every outcome is recorded** in `automationEvents`: `sent`, `failed` (with a
reason code) or `skipped` (with the reason). Nothing is dropped silently.

**The error workflow.** When a run of workflow 1 or 2 fails, workflow 3 tells
Convex which workflow, node and execution it was. If the run was handling one
notification, the report names that event, so the failure is tied to its
loan.

**Admin → Automation** separates the two questions an admin has. "Needs
attention" (with a count, or "All clear") is what failed and has not been
delivered since; it is never filtered or paged. "History" is the log of every
recent notification, reminder and failed run, newest first, with a filter per
outcome (Failed, Sent, Delivered on retry, Skipped) and pages. The Admin page
has four tabs (Automation, Loans, Listings, People) and opens on Automation;
that tab carries a red count whenever something needs attention, so it is
visible from the other three. Loans, Listings and People each have a search
box and pages.

What happens when something is down:

| Situation | Result |
|---|---|
| n8n or the tunnel is down, or the tunnel address changed | The loan action succeeds. Delivery is retried for about two and a half minutes, then recorded as failed under "Needs attention". It is not sent later. |
| The mail server is down | Workflow 1 fails after its own retries and answers `500`; Convex retries; the failed run is reported with its loan. If mail is back within the retry window the email goes out, both rows leave "Needs attention", and "History" shows them as "Delivered on retry". |
| One borrower's reminder cannot be sent | Reported as `failed` for that loan; the others are still sent. The loan is listed again on the next run. |
| Convex is unreachable from n8n | The run fails after retries. The error report also goes to Convex, so if it is still unreachable the failure is visible only in n8n's execution list. |
| Notifications are not configured | Each one is recorded as skipped (`NOT_CONFIGURED`) and shown to admins; the app works. |
| The recipient has no verified email | Recorded as skipped; the person sees why on their loan and in the header. |

## 8. Testing

```bash
npm test                         # all suites (647 tests in 29 files at the time of writing)
npm test -- convex/hmac.test.ts  # one file
npm run lint                     # includes the import rule from section 5
npx next typegen                 # once on a fresh clone: generates Next's route types
npx tsc --noEmit
npm run build                    # needs .env.local
```

- **`convex/*.test.ts`** run the real Convex functions against an in-memory
  backend (`convex-test`), calling them as a signed-in user, an admin, a
  stranger or an unsigned HTTP client. They cover access rules, the state
  machine, date rules, the signed endpoints, notifications with a fake n8n,
  and what each query returns.
- **`n8n/*.test.ts`** scan the committed workflow files for secrets, check
  their structure, and run the JavaScript of the signing and verifying nodes
  against `convex/hmac.ts`.
- **`src/lib/*.test.ts`** cover the pure functions behind the UI (dates,
  loan phases, wording).
- **`npm run n8n:smoke`** is the live check of the running stack.

Security rules were written test first: the test was added, seen to fail,
and then the rule was implemented. The history shows it where a change was
split: `64dab60` added the edge-case tests, and the three fixes they exposed
follow as separate commits (`46bb52b`, `a3231a1`, `8dc29d6`). Several tests
are tripwires rather than behaviour checks: the complete list of
client-callable functions, the exact fields of each query, the transition
table, the files allowed to write a loan or a role, and the route list. Adding
to any of them requires editing a test on purpose.

Not covered by automated tests: React components and browser flows (those
were checked by hand), and the Clerk and Convex dashboards.

## 9. Known limits

**Time**
- The server has no time zone. "Today", "started" and "overdue" use bounds
  that hold anywhere on Earth, so a booking can no longer be cancelled from
  10:00 UTC on the day before it starts, and a loan counts as overdue only
  once its last day is over everywhere.

**Scale and abuse**
- Lists are capped at the newest 200 rows (tools, loans, users, automation
  events; 100 tools on the public page). The search boxes, filters and pages
  on the Admin page work in the browser over those rows, not on the server.
  The page says when a list has reached the cap, but an admin cannot find or
  reach anything older from it.
- There is no rate limiting on any function.
- Length limits count UTF-16 units, and the "name must contain something
  visible" check does not catch every blank-looking character. An admin
  removing the listing is the backstop.

**Lending rules**
- Approving a request does not decline other pending requests for the same
  days; approving one of those then fails with a clear message.
- An admin cannot close a loan. If an owner stops responding while a tool is
  out, the loan stays open and the listing cannot be removed.
- Deleting a Clerk account changes nothing in Convex: the user's row,
  listings and loans stay. A changed name or email is picked up the next time
  that user opens the app.
- The first admin is made from the command line; there is no screen to
  promote someone.

**Notifications**
- A notification that fails all four attempts is never sent later. There is
  no resend, and an item leaves "Needs attention" only by being delivered;
  there is no "mark as handled". Old items drop off after 300 newer events.
- Two quick changes to one loan are separate deliveries and can arrive in
  either order.
- Workflow 1 remembers handled events in one n8n instance, for 24 hours.
- Overdue reminders repeat daily with no end, at most 100 per run. If the
  email is sent but the report to Convex fails, the next run sends it again.
- A failed n8n run names its loan only when workflow 1 could not send an
  email. Runs started by hand (`npm run n8n:remind`) do not trigger the error
  workflow; the command prints the outcome instead.
- Email goes to a mock inbox. Nothing is delivered to a real mailbox.

**Signing**
- The same request can be replayed to the same endpoint within five minutes.
  Idempotency makes that harmless; there is no nonce store.
- The host is not part of the signature (each direction has its own secret
  instead), and a reverse proxy in front of either side must not rewrite
  paths.

**Local setup**
- The tunnel is a Cloudflare quick tunnel: a new address on every start, no
  uptime guarantee, and Cloudflare terminates TLS.
- n8n's Code nodes are allowed to read environment variables so workflows can
  hold a secret's name and not its value. That suits a single-purpose
  instance only. n8n also logs that its internal task-runner mode is
  deprecated.
- `ws` is pinned by an `overrides` entry in `package.json` for advisory
  GHSA-37g9-w4hg-h9qr, which affected the Convex CLI only; `npm audit`
  reports 0 vulnerabilities. Remove it once Convex ships a fixed version.
- There is no CI and no deployment configuration; everything runs locally
  against a Convex dev deployment.

## 10. What I would change for production

1. **A community time zone.** Store one zone per community as a server
   setting and judge "today", "started" and "overdue" in it, replacing the
   any-zone bounds in `convex/dates.ts`.
2. **Clerk webhooks.** Verified `user.updated` and `user.deleted` events into
   a signed Convex endpoint: keep email in step, and on deletion close the
   person's open requests and bookings through `transitionLoan`, remove
   listings with no loan out, and anonymise the row. Add an audited admin
   action to close a stuck loan, and a periodic reconciliation with Clerk.
3. **Rate limiting, and paging and search on the server.** Per-user limits
   on requests and listings. Cursor pagination in place of the fixed caps,
   with search indexes on tool and user names, so the Admin page's search
   and pages reach every row and not only the newest 200.
4. **Resend and "mark as handled".** An admin action to resend a failed
   notification (same event id, so still at most one email) and one to
   acknowledge an item, both recorded with who did it.
5. **A real email provider** as an n8n credential, with a verified sender
   domain, bounce handling feeding back into "Needs attention", and an
   unsubscribe setting per user.
6. **A stable, private path to n8n.** A hosted n8n or a named tunnel with a
   fixed hostname behind a normal reverse proxy, so the address does not
   change and `n8n:connect` is not needed. Secrets from n8n's external
   secrets store instead of container environment variables, and an external
   task runner.
7. **Ordering.** Put a per-loan sequence number in the event so the receiver
   can drop an event older than one it has handled, and move workflow 1's
   list of handled events to shared storage so it works with more than one
   n8n instance.
8. **Reminders.** Cap how many times a loan is reminded and tell the owner
   when the cap is reached; record "about to send" before sending so a failed
   report cannot cause a second email.
9. **Monitoring.** Alert on any item in "Needs attention", on a daily run
   that did not happen, and on the error workflow itself failing, outside the
   app (n8n and Convex logs to one place). Rotate the two signing secrets on
   a schedule; `n8n:setup` already writes both sides in one step.
10. **Delivery.** CI running the gate from section 8 and the smoke script
    against a staging stack, a Convex production deployment with its own Clerk
    instance, and browser tests for the main flows.
