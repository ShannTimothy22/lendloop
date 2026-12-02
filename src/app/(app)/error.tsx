"use client"; // Error boundaries must be Client Components

import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { friendlyError } from "@/lib/errors";

/**
 * The error state for every signed-in page. Convex's useQuery re-throws a
 * failed query during render; this boundary catches it, so the navigation
 * stays on screen and the page area shows what went wrong.
 *
 * friendlyError decides the text, so a FORBIDDEN from an admin-only query
 * reads as "You don't have permission to do that." rather than a stack trace.
 */
export default function AppError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div
      role="alert"
      className="rounded-lg border border-red-200 px-6 py-10 text-center dark:border-red-900"
    >
      <p className="font-medium">This page couldn&apos;t be loaded</p>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        {friendlyError(error)}
      </p>
      <div className="mt-4 flex justify-center">
        <Button onClick={() => retry()}>Try again</Button>
      </div>
    </div>
  );
}
