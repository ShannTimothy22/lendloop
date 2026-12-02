import type { AuthConfig } from "convex/server";

// Convex accepts a JWT only if BOTH of these match:
//   - `iss` equals this domain, so the token was signed by our Clerk instance
//     (Convex fetches that instance's public keys from the domain to check the
//     signature), and
//   - `aud` contains "convex", so the token was minted for Convex and not for
//     some other service that also trusts the same Clerk instance.
//
// The domain is read from an env var set in the Convex dashboard, so dev and
// prod deployments each point at their own Clerk instance without a code
// change. `convex dev` / `convex deploy` refuse to push while the variable is
// unset, so a missing value fails the deploy instead of silently disabling auth.
export default {
  providers: [
    {
      domain: process.env.CLERK_FRONTEND_API_URL!,
      applicationID: "convex",
    },
  ],
} satisfies AuthConfig;
