"use client";

import { useAuth } from "@clerk/nextjs";
import {
  useConvexAuth,
  useMutation,
  useQuery,
  type OptionalRestArgsOrSkip,
} from "convex/react";
import type { FunctionReference, FunctionReturnType } from "convex/server";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api } from "../../convex/_generated/api";

// The race this file prevents
// ---------------------------
// Signing in with Clerk does not create our `users` row; the users.store
// mutation does. Right after the very first sign-in there is a window where
// the browser already holds a valid Clerk session but the row does not exist
// yet. Any userQuery sent in that window is (correctly) rejected by the server
// with NOT_REGISTERED, and because Convex's useQuery re-throws server errors
// during render, the new user's first page view would crash.
//
// So: call users.store first, and keep every user query on "skip" until it
// has succeeded. Two details matter:
//
//   1. We wait for Convex's `isAuthenticated`, not Clerk's `isSignedIn`.
//      Clerk reports signed-in as soon as the browser has a session, which is
//      before Convex has received and verified the JWT. A mutation sent in
//      that gap would arrive without an identity.
//   2. "Registered" is remembered per Clerk user id, so if someone signs out
//      and a different person signs in on the same tab, the second person's
//      queries wait for their own users.store call.
//
// This is a UX guard only. The security boundary is the server: a client that
// skips this component still gets NOT_REGISTERED, never data.

type Me = FunctionReturnType<typeof api.users.me>;

export type CurrentUser =
  /** Auth is still resolving, or users.store / users.me is in flight. */
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "ready"; user: Me }
  /** users.store failed (e.g. network). `retry` runs it again. */
  | { status: "error"; retry: () => void };

const CurrentUserContext = createContext<CurrentUser | null>(null);

type StoreResult = { clerkUserId: string; attempt: number; ok: boolean };

export function CurrentUserProvider({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const { userId: clerkUserId } = useAuth();
  const storeUser = useMutation(api.users.store);

  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<StoreResult | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !clerkUserId) {
      return;
    }
    // If the user changes or the component unmounts while the mutation is in
    // flight, ignore its outcome instead of recording it for the wrong user.
    let cancelled = false;
    storeUser().then(
      () => {
        if (!cancelled) setResult({ clerkUserId, attempt, ok: true });
      },
      (error: unknown) => {
        console.error("users.store failed", error);
        if (!cancelled) setResult({ clerkUserId, attempt, ok: false });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, clerkUserId, attempt, storeUser]);

  // Only an outcome for the user who is signed in right now counts.
  const current =
    result !== null &&
    result.clerkUserId === clerkUserId &&
    result.attempt === attempt
      ? result
      : null;
  const registered = isAuthenticated && current?.ok === true;

  const me = useQuery(api.users.me, registered ? {} : "skip");
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  const value = useMemo<CurrentUser>(() => {
    if (isLoading) return { status: "loading" };
    if (!isAuthenticated) return { status: "signedOut" };
    if (current?.ok === false) return { status: "error", retry };
    if (!registered || me === undefined) return { status: "loading" };
    return { status: "ready", user: me };
  }, [isLoading, isAuthenticated, current, registered, me, retry]);

  return (
    <CurrentUserContext.Provider value={value}>
      {children}
    </CurrentUserContext.Provider>
  );
}

/** The signed-in user's profile and role, plus the sign-in/registration state. */
export function useCurrentUser(): CurrentUser {
  const value = useContext(CurrentUserContext);
  if (value === null) {
    throw new Error("useCurrentUser must be used inside <CurrentUserProvider>.");
  }
  return value;
}

/**
 * Drop-in replacement for Convex's useQuery for any userQuery / adminQuery
 * function. It stays on "skip" (returns undefined, sends nothing) until the
 * caller's users row exists, so components never have to repeat that check.
 * Public queries such as tools.listPublic should keep using plain useQuery.
 */
export function useUserQuery<Query extends FunctionReference<"query">>(
  query: Query,
  ...args: OptionalRestArgsOrSkip<Query>
): FunctionReturnType<Query> | undefined {
  const { status } = useCurrentUser();
  const gated = (
    status === "ready" ? args : ["skip"]
  ) as OptionalRestArgsOrSkip<Query>;
  return useQuery(query, ...gated);
}
