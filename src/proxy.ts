import { clerkMiddleware } from "@clerk/nextjs/server";

// Next.js 16 calls this file "proxy" (it was "middleware" before).
//
// With no options, clerkMiddleware does not block or redirect anything: it
// only lets Clerk read and refresh the session cookie on each request. That is
// deliberate. Authorization is enforced where the data lives, in the Convex
// functions (convex/functions.ts), so there is no second set of route rules
// here that could drift out of sync with them.
export default clerkMiddleware();

export const config = {
  matcher: [
    // Skip Next.js internals and static files, unless found in search params.
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    // Always run for API routes.
    "/(api|trpc)(.*)",
  ],
};
