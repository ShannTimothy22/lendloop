"use client";

import { SignInButton, SignOutButton } from "@clerk/nextjs";
import { useCurrentUser } from "./CurrentUserProvider";

const primaryButton =
  "rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600";
const quietButton =
  "rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium transition-colors hover:bg-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 dark:border-zinc-700 dark:hover:bg-zinc-800";

/**
 * Header controls: the sign-in button when signed out, the user's name and a
 * sign-out button when signed in.
 *
 * The state comes from useCurrentUser (Convex's view of the session plus our
 * users row), not from Clerk alone. "Signed in" here therefore means the
 * backend has accepted the session and the user is registered, which is the
 * same condition the server checks. The name shown is the one stored in our
 * users table.
 */
export function AuthControls() {
  const current = useCurrentUser();

  if (current.status === "loading") {
    return (
      <div
        aria-hidden
        className="h-9 w-44 animate-pulse rounded-md bg-zinc-200 dark:bg-zinc-800"
      />
    );
  }

  if (current.status === "signedOut") {
    return (
      <SignInButton mode="modal">
        <button type="button" className={primaryButton}>
          Sign in to lend or borrow
        </button>
      </SignInButton>
    );
  }

  if (current.status === "error") {
    return (
      <div className="flex items-center gap-3 text-sm">
        <span role="alert" className="text-red-700 dark:text-red-400">
          We couldn&apos;t set up your account.
        </span>
        <button type="button" onClick={current.retry} className={quietButton}>
          Try again
        </button>
        <SignOutButton>
          <button type="button" className={quietButton}>
            Sign out
          </button>
        </SignOutButton>
      </div>
    );
  }

  // The server stores an email only when Clerk reports it as verified, so a
  // missing email here means notifications have nowhere to go. Say so instead
  // of letting the user find out when a reminder never arrives.
  const hasVerifiedEmail = current.user.email !== undefined;

  return (
    <div className="flex flex-col items-end gap-1.5 text-sm">
      <div className="flex items-center gap-3">
        <span
          className="max-w-40 truncate font-medium"
          title={current.user.name}
        >
          {current.user.name}
        </span>
        <SignOutButton>
          <button type="button" className={quietButton}>
            Sign out
          </button>
        </SignOutButton>
      </div>
      {!hasVerifiedEmail && (
        <p
          role="status"
          className="rounded-md bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          No verified email on file. Notifications can&apos;t reach you.
        </p>
      )}
    </div>
  );
}
