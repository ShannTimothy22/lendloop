"use client";

import { useAuth } from "@clerk/nextjs";
import { ConvexReactClient } from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import type { ReactNode } from "react";

// NEXT_PUBLIC_CONVEX_URL is the deployment's public address, not a secret:
// every visitor's browser needs it. Access control happens inside the Convex
// functions, never by hiding this URL.
const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!);

/**
 * Connects the Convex client to Clerk: it asks Clerk for a JWT (audience
 * "convex"), sends it over the Convex connection and refreshes it before it
 * expires. Must be rendered inside <ClerkProvider>.
 */
export function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
      {children}
    </ConvexProviderWithClerk>
  );
}
