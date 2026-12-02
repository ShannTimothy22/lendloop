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
