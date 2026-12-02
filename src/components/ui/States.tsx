import type { ReactNode } from "react";

/** Placeholder rows shown while a query is loading. */
export function LoadingRows({ rows = 3 }: { rows?: number }) {
  return (
    <ul aria-busy="true" aria-label="Loading" className="space-y-3">
      {Array.from({ length: rows }, (_, row) => (
        <li
          key={row}
          className="h-20 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900"
        />
      ))}
    </ul>
  );
}

/** Shown when a query succeeded and there is simply nothing to list. */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-zinc-300 px-6 py-10 text-center dark:border-zinc-700">
      <p className="font-medium">{title}</p>
      {children && (
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          {children}
        </p>
      )}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

/** An error message for a failed action, announced to screen readers. */
export function InlineError({ message }: { message: string | null }) {
  if (message === null) {
    return null;
  }
  return (
    <p
      role="alert"
      className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-300"
    >
      {message}
    </p>
  );
}

export function PageHeading({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      {children && (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{children}</p>
      )}
    </div>
  );
}

export const cardClass =
  "rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";

export const fieldClass =
  "mt-1 block w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm shadow-xs focus:border-emerald-600 focus:outline-2 focus:outline-emerald-600 dark:border-zinc-700 dark:bg-zinc-900";

export const mutedClass = "text-sm text-zinc-600 dark:text-zinc-400";
