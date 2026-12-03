This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Automation (n8n)

n8n runs locally in Docker and sends the emails. There are two workflows:

1. **Request notification.** When a borrow request is created or changes
   status, Convex calls an n8n webhook and the other party gets an email.
2. **Overdue reminders.** Once a day (08:00 UTC) n8n asks Convex which loans
   are overdue, emails each borrower, and reports back per loan whether that
   worked.
3. **Report failed runs.** The error workflow of the other two. When a run of
   either fails, it tells Convex, which records the failure so that it is
   visible in the app and not only inside n8n.

The app's backend (Convex) runs in the cloud, so it reaches the local n8n
through a tunnel that is part of the same `docker compose` setup. Emails go to
a mock inbox, never to a real mailbox.

You need Docker Desktop running and the app already set up (`npx convex dev`
has run at least once).

```bash
npm run n8n:setup      # once: create the two signing secrets
docker compose up -d   # n8n, mock inbox, gateway, tunnel
npm run n8n:connect    # give Convex the tunnel address and test the connection
```

`docker compose up -d` returns before n8n is ready: n8n needs about 30 seconds
to start, and about a minute the very first time. You do not have to wait
yourself. `n8n:connect` can be run right away; it waits (up to four minutes)
until the workflow answers, and if it never does it says so and changes
nothing.

`n8n:connect` ends with "Connection test passed" and a test email in the mock
inbox at <http://localhost:8025>. From then on, creating, approving, declining,
cancelling or returning a loan in the app sends an email to the other party.
A cancelled loan also says in the app who cancelled it: you, the other party
by name, or "an admin removed the listing" (which admin is not shown to
anyone).

Run `npm run n8n:connect` again after every `docker compose up` or restart: the
tunnel gets a new random address each time it starts.

| What | Where |
|---|---|
| Mock inbox (Mailpit) | <http://localhost:8025> |
| n8n editor | <http://localhost:5678> (asks you to create a local owner account on first visit; the workflows run without it) |
| Workflow files | `n8n/workflows/`, imported and published automatically on every start |

Other commands:

- `npm run n8n:smoke` tests the workflow without Convex: ten forged, altered,
  stale, unsigned or misaddressed requests must each get `401` and no email
  (among them a valid signature made for another path or method), and one
  correctly signed request must produce one email. It also sends the valid
  event two more times and expects `200` with no second email. Then it checks
  the Convex endpoints the same way: unsigned and wrongly signed requests get
  `401`, and so does a correctly signed request replayed to a different
  endpoint. Add `-- --tunnel` to go through the public address.
- `npm run n8n:remind` runs the overdue-reminder workflow now instead of
  waiting for 08:00 UTC. To see a reminder, a loan has to be overdue: in the
  Convex dashboard (Data → `loans`), set an approved loan's `startDate` and
  `endDate` to dates at least two days in the past, then run the command. A
  loan is reminded at most once per day.
- `npx convex run notifications:ping` repeats the connection test.
- `npm run n8n:export` writes workflows edited in the n8n editor back to
  `n8n/workflows/`. Edits that are not exported are replaced by the files on
  the next start.
- `docker compose down` stops everything; add `-v` to also delete n8n's data.

What the automation did is shown in the app. A loan card lists its latest
events ("Overdue reminder sent to you 2 days ago", "Approval email to you
skipped today: no verified email on file"). Each person sees only the events
about messages to themselves; an owner also sees whether overdue reminders
went out to the borrower, but not why one did not. Admins see everything, with
reasons.

The Admin page has an "Automation" section in two parts:

- **Needs attention**: what failed and has not been delivered since, failed
  n8n runs, and messages skipped because notifications are not set up. The
  heading shows the count, or "All clear".
- **History**: what needs no action. A message that failed and then went out
  is marked "Delivered on retry" (on the loan card too), and so is the failed
  n8n run behind it. Messages skipped because the recipient has no verified
  email are listed here as well.

A failed n8n run says which loan it belongs to (tool and dates) when the run
was handling one notification: workflow 1 names the event in the error it
raises, and the error workflow passes on that id and nothing else of the
error text. An item leaves "Needs attention" only by being delivered; there is
no "mark as handled" button.

How it is secured:

- **Signed requests, in both directions.** Every call between Convex and n8n
  carries an HMAC-SHA256 signature over
  `timestamp + "." + method + "." + path + "." + body`. The receiving side
  recomputes it, compares in constant time, and refuses anything more than
  five minutes old. An invalid request gets `401` and nothing happens. Each
  direction has its own secret (`N8N_WEBHOOK_SECRET` for Convex → n8n,
  `CONVEX_HTTP_SECRET` for n8n → Convex), so one leaking does not open the
  other.
- **A signature is good for one endpoint.** Because the method and the path
  are signed, a request captured on its way to one endpoint is refused at
  every other. The receiver uses the method and path it was actually called
  at (in n8n, the ones its webhook is served at), not anything the request
  says about itself. A reverse proxy in front of either side must therefore
  not rewrite paths. Convex also refuses any request with a query string,
  since that would travel outside the signature.
- **No unauthenticated endpoint.** Convex's HTTP endpoints
  (`POST /automation/overdue-loans`, `POST /automation/reminder-result`,
  `POST /automation/workflow-error`) can only be defined through one wrapper
  that verifies the signature before the handler runs; a lint rule and a test
  enforce that.
- **Nothing that writes is a GET.** Asking for the overdue loans also records
  which borrowers could not be reminded, so it is a POST, with no body.
- **Idempotent write-backs.** A reminder result is stored under loan id +
  date, so n8n retrying a report never creates a second record, and a loan
  already reminded today is not listed again. This is also what makes the one
  replay the signature cannot stop, the same request to the same endpoint
  within five minutes, harmless.
- **Secrets stay out of the repo.** `npm run n8n:setup` generates them and
  writes them to `n8n/.env` (gitignored) and to the Convex deployment's
  environment variables, nowhere else. The workflow files refer to them by
  name. `npm test` fails if a file under `n8n/` contains a secret-looking
  value, a captured email address or a machine-specific URL.
- **One door.** Every port is bound to `127.0.0.1`. The tunnel does not point
  at n8n but at a small gateway that forwards a single path
  (`POST /webhook/lendloop-loan-events`) and answers `404` to everything else,
  so the n8n editor and its login are not reachable from the internet.
- **Minimal data.** A notification carries the event and its id, the loan id,
  the tool name, the dates, who acted, and the recipient's name and email. The
  overdue list carries the loan id, the tool name, the due date, the owner's
  name, and the borrower's name and email. Nothing else leaves the database,
  and a borrower without a verified email is not sent to n8n at all.
- **No silent failures.** Each notification and each reminder ends as a row in
  the `automationEvents` table: `sent`, `failed` (with the reason, after
  retries) or `skipped` (for example `NO_VERIFIED_EMAIL`). A failed
  notification never undoes the loan action that caused it. The nodes that
  call out retry on their own, and a run that still fails is reported by the
  error workflow as a `workflow_error` row naming the workflow, the node and
  the execution id. It does not include the error message, which can quote an
  email address; the details are in n8n under that execution id. (To see it:
  `docker compose stop mailpit`, trigger a notification, start it again.)

The tunnel is a development convenience. It is a Cloudflare "quick tunnel":
no account, no uptime guarantee, and Cloudflare terminates the TLS connection,
so it can see what passes through. In production n8n would have its own HTTPS
address and the tunnel and gateway would be replaced by a normal reverse proxy.

## Security notes

### `ws` advisory (GHSA-37g9-w4hg-h9qr)

**What it is.** `npm audit` reported one high-severity advisory,
[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr):
"ws: memory exhaustion DoS via unbounded automatic pong responses", affecting
`ws` 8.0.0 to 8.22.2. `ws` is not a direct dependency of this project. It comes
in through `convex`, which pins it to exactly 8.21.0 (still true in 1.51.0, the
latest release at the time of writing), so `convex`, `convex-helpers` and
`convex-test` were all flagged for the same single issue.

**Who it affects.** Only the Convex CLI running on a developer machine
(`npx convex ...`), which uses `ws` to open WebSocket connections to Convex's
own servers. The deployed app does not use it: browsers use their native
WebSocket, Convex functions run on Convex's infrastructure, and the Next.js
build output contains no reference to `ws`.

**What we did.** `npm audit fix` could only offer a downgrade of `convex` to
1.31.7, which is older than `convex-helpers` and `convex-test` support. Instead,
`package.json` forces a patched version:

```json
"overrides": { "ws": "^8.23.0" }
```

This runs the Convex CLI on a `ws` version Convex has not pinned itself, so it
was checked after the change: `npm audit` reports 0 vulnerabilities, and
`npm test`, `npx tsc --noEmit`, `npx convex dev --once` and
`npx convex network-test` (which opens a real WebSocket through `ws`) all pass.
The override should be removed once `convex` ships with `ws` 8.23.0 or later.
