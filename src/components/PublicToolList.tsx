"use client";

import { useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { CATEGORY_LABELS } from "@/lib/toolLabels";

/**
 * The public, read-only tool list. This is the one place that uses plain
 * useQuery instead of useUserQuery, because tools.listPublic is the app's only
 * unauthenticated function.
 *
 * The server returns { name, category } and nothing else, so there is no owner
 * or id here to hide: the browser never receives them. Tool names are text
 * typed by other users; React escapes them when rendering, so a name such as
 * "<script>..." is shown as text and not executed.
 */
export function PublicToolList() {
  const tools = useQuery(api.tools.listPublic);

  if (tools === undefined) {
    return (
      <ul aria-busy="true" aria-label="Loading tools" className="space-y-2">
        {[0, 1, 2].map((row) => (
          <li
            key={row}
            className="h-12 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900"
          />
        ))}
      </ul>
    );
  }

  if (tools.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 px-6 py-10 text-center dark:border-zinc-700">
        <p className="font-medium">No tools on the board yet</p>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Got a drill or a tent gathering dust? Sign in and be the first
          neighbor to list one.
        </p>
      </div>
    );
  }

  return (
    <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
      {tools.map((tool, index) => (
        // Ids are deliberately not part of the public response, so the list
        // position is the key. That is fine for a list that is only displayed.
        <li
          key={index}
          className="flex items-center justify-between gap-4 px-4 py-3"
        >
          <span className="min-w-0 truncate font-medium">{tool.name}</span>
          <span className="shrink-0 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
            {CATEGORY_LABELS[tool.category]}
          </span>
        </li>
      ))}
    </ul>
  );
}
