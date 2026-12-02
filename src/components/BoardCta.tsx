"use client";

import Link from "next/link";
import { useCurrentUser } from "./CurrentUserProvider";
import { buttonClass } from "./ui/Button";

/**
 * On the public page, signed-in visitors get a way into the app. Signed-out
 * visitors see nothing here; their call to action is the sign-in button.
 */
export function BoardCta() {
  const current = useCurrentUser();
  if (current.status !== "ready") {
    return null;
  }
  return (
    <div className="flex flex-wrap gap-3">
      <Link href="/browse" className={buttonClass("primary")}>
        Open the board
      </Link>
      <Link href="/listings" className={buttonClass("secondary")}>
        List a tool
      </Link>
    </div>
  );
}
