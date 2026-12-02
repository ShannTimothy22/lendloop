"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { useUserQuery } from "@/components/CurrentUserProvider";
import { Button, buttonClass } from "@/components/ui/Button";
import { EmptyState, LoadingRows, PageHeading } from "@/components/ui/States";
import {
  CATEGORY_LABELS,
  TOOL_CATEGORIES,
  type ToolCategory,
} from "@/lib/toolLabels";
import { useToday } from "@/lib/useToday";
import { RequestDialog } from "./RequestDialog";
import { ToolCard, type BoardTool } from "./ToolCard";

type Filter = ToolCategory | "all";

export function BrowseView() {
  const [filter, setFilter] = useState<Filter>("all");
  // The category is filtered on the server (it uses the by_category index),
  // so the browser only ever receives the tools it is going to show.
  const tools = useUserQuery(
    api.tools.list,
    filter === "all" ? {} : { category: filter },
  );
  const today = useToday();
  const [requestingId, setRequestingId] = useState<Id<"tools"> | null>(null);
  // Looked up from the live list each render, so the dialog always shows the
  // current bookings, and closes by itself if the listing disappears.
  const requesting =
    tools?.find((tool) => tool._id === requestingId) ?? null;

  return (
    <>
      <PageHeading title="Browse tools">
        Everything your neighbors are lending. Ask for the days you need and
        the owner decides.
      </PageHeading>

      <CategoryFilter value={filter} onChange={setFilter} />

      <ToolBoard
        tools={tools}
        today={today}
        filter={filter}
        onClearFilter={() => setFilter("all")}
        onRequest={(tool) => setRequestingId(tool._id)}
      />

      <RequestDialog
        tool={requesting}
        today={today}
        onClose={() => setRequestingId(null)}
      />
    </>
  );
}

export function CategoryFilter({
  value,
  onChange,
}: {
  value: Filter;
  onChange: (next: Filter) => void;
}) {
  const options: { value: Filter; label: string }[] = [
    { value: "all", label: "All" },
    ...TOOL_CATEGORIES.map((category) => ({
      value: category,
      label: CATEGORY_LABELS[category],
    })),
  ];
  return (
    // Scrolls sideways on narrow screens instead of wrapping into rows.
    <div
      role="group"
      aria-label="Filter by category"
      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`min-h-9 shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
              active
                ? "border-emerald-600 bg-emerald-600 text-white"
                : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** The list itself, with its loading and empty states. */
export function ToolBoard({
  tools,
  today,
  filter,
  onClearFilter,
  onRequest,
}: {
  tools: BoardTool[] | undefined;
  /** null until the browser has told us what day it is. */
  today: string | null;
  filter: Filter;
  onClearFilter: () => void;
  onRequest: (tool: BoardTool) => void;
}) {
  if (tools === undefined || today === null) {
    return <LoadingRows />;
  }
  if (tools.length === 0 && filter !== "all") {
    return (
      <EmptyState
        title={`Nothing in ${CATEGORY_LABELS[filter]} yet`}
        action={<Button onClick={onClearFilter}>Show all categories</Button>}
      >
        Try another category, or list one of your own.
      </EmptyState>
    );
  }
  if (tools.length === 0) {
    return (
      <EmptyState
        title="No tools on the board yet"
        action={
          <Link href="/listings" className={buttonClass("primary")}>
            List a tool
          </Link>
        }
      >
        Be the first neighbor to share one.
      </EmptyState>
    );
  }
  return (
    <ul className="space-y-3">
      {tools.map((tool) => (
        <ToolCard
          key={tool._id}
          tool={tool}
          today={today}
          onRequest={onRequest}
        />
      ))}
    </ul>
  );
}
