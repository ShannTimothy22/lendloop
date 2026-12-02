"use client";

import { SignInButton } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { AuthControls } from "./AuthControls";
import { useCurrentUser, useUserQuery } from "./CurrentUserProvider";
import { buttonClass } from "./ui/Button";
import { EmptyState, LoadingRows } from "./ui/States";

const NAV: { href: string; label: string }[] = [
  { href: "/browse", label: "Browse" },
  { href: "/listings", label: "My listings" },
  { href: "/requests", label: "My requests" },
  { href: "/incoming", label: "Incoming" },
];

/**
 * Frame for the signed-in pages: header, section navigation, and a gate that
 * shows a sign-in prompt instead of the page when there is no session.
 *
 * The gate and the hidden Admin link are for the user's convenience only.
 * Nothing here protects data: the pages are public JavaScript that anyone can
 * load, and every query and mutation they call checks the caller again on the
 * server (userQuery / adminQuery in convex/functions.ts). A signed-out
 * visitor who gets past this component still receives UNAUTHENTICATED, and a
 * regular user who types /admin still receives FORBIDDEN.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const current = useCurrentUser();
  const pathname = usePathname();
  // The Admin link is shown only to admins so nobody else is offered a page
  // they cannot use. See the comment above: this is not what protects it.
  const isAdmin = current.status === "ready" && current.user.role === "admin";
  const items = isAdmin ? [...NAV, { href: "/admin", label: "Admin" }] : NAV;

  // Two counts for the signed-in user, kept live by Convex. The server works
  // them out from the session, so they are this user's and nobody else's.
  const counts = useUserQuery(api.loans.navCounts);
  const badges: Record<string, { count: number; meaning: string } | undefined> =
    {
      "/incoming": {
        count: counts?.incomingPending ?? 0,
        meaning: "waiting for your answer",
      },
      "/requests": {
        count: counts?.requestUpdates ?? 0,
        meaning: "updated since you last looked",
      },
    };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-6 font-sans sm:px-6 sm:py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <Link href="/" className="text-xl font-semibold tracking-tight">
          Lend<span className="text-emerald-600">Loop</span>
        </Link>
        <AuthControls />
      </header>

      {current.status === "ready" && (
        // Scrolls sideways on narrow screens instead of wrapping.
        <nav aria-label="Sections" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <ul className="flex min-w-max gap-1 border-b border-zinc-200 dark:border-zinc-800">
            {items.map((item) => {
              const active = pathname === item.href;
              const badge = badges[item.href];
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm font-medium whitespace-nowrap transition-colors ${
                      active
                        ? "border-emerald-600 text-emerald-700 dark:text-emerald-400"
                        : "border-transparent text-zinc-600 hover:text-foreground dark:text-zinc-400"
                    }`}
                  >
                    {item.label}
                    {badge && badge.count > 0 && (
                      <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-amber-500 px-1.5 text-xs leading-5 font-semibold text-black">
                        {badge.count}
                        <span className="sr-only"> {badge.meaning}</span>
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      <main className="flex flex-1 flex-col gap-6">
        {current.status === "loading" && <LoadingRows />}
        {current.status === "signedOut" && (
          <EmptyState
            title="Sign in to use the board"
            action={
              <SignInButton mode="modal">
                <button type="button" className={buttonClass("primary")}>
                  Sign in to lend or borrow
                </button>
              </SignInButton>
            }
          >
            Browsing, lending and borrowing are for signed-in neighbors.
          </EmptyState>
        )}
        {current.status === "error" && (
          <EmptyState title="We couldn't set up your account">
            Use &ldquo;Try again&rdquo; at the top of the page.
          </EmptyState>
        )}
        {current.status === "ready" && children}
      </main>
    </div>
  );
}
