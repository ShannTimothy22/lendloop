"use client";

import { useCallback, useState } from "react";
import { friendlyError } from "./errors";

/**
 * Runs one mutation at a time for a row or a form and tracks what the UI
 * needs to show: which action is in flight (for the button's pending state)
 * and the friendly message if it failed.
 *
 * `pending` holds the key of the running action, so a row with several
 * buttons can put only the clicked one into its pending label while the
 * others are simply disabled.
 */
export function useAsyncAction() {
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Resolves to true if the action succeeded. */
  const run = useCallback(
    async (key: string, action: () => Promise<unknown>): Promise<boolean> => {
      setPending(key);
      setError(null);
      try {
        await action();
        return true;
      } catch (caught) {
        setError(friendlyError(caught));
        return false;
      } finally {
        setPending(null);
      }
    },
    [],
  );

  const clearError = useCallback(() => setError(null), []);

  return { pending, error, run, clearError };
}
