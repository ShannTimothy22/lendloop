"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useRef, useState, type ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import {
  AUTOMATION_LOG_LIMIT,
  LIST_LIMIT,
  OPEN_PROBLEMS_LIMIT,
} from "../../../convex/limits";
import type { BoardTool } from "@/components/browse/ToolCard";
import {
  useCurrentUser,
  useUserQuery,
} from "@/components/CurrentUserProvider";
import { LoanCard, byUrgency } from "@/components/loans/LoanCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/Dialog";
import {
  EmptyState,
  InlineError,
  LoadingRows,
  PageHeading,
  cardClass,
  fieldClass,
  mutedClass,
} from "@/components/ui/States";
import {
  ADMIN_TABS,
  countLabel,
  isCapped,
  matchesSearch,
  nextTab,
  paginate,
  type AdminTabId,
} from "@/lib/adminLists";
import {
  AUTOMATION_FILTERS,
  countByFilter,
  describeAll,
  describeRow,
  filterRows,
  needsAttention,
  newestFirst,
  rowBadge,
  type AutomationFilter,
} from "@/lib/automationLabels";
import { LOAN_STATUS, cancelledNote } from "@/lib/loanLabels";
import { CATEGORY_LABELS } from "@/lib/toolLabels";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { useToday } from "@/lib/useToday";

export type AdminLoan = FunctionReturnType<typeof api.loans.listAll>[number];
export type AdminPerson = FunctionReturnType<
  typeof api.users.listForAdmin
>[number];
export type AutomationEventRow = FunctionReturnType<
  typeof api.automationEvents.recentEvents
>[number];

/**
 * The admin page.
 *
 * The role check below decides what to DRAW, and the Admin link in the
 * navigation is hidden for non-admins, but neither is what keeps this data
 * private. This file is shipped to every browser, and `current.user.role` is
 * just a value in the page's memory that anyone can change in dev tools. What
 * stops a regular user is on the server: loans.listAll, users.listForAdmin
 * and automationEvents.recentEvents are adminQuery, setTrustedLender is
 * adminMutation, and tools.remove checks
 * owner-or-admin. Each one looks up the caller's role in the database on
 * every call and answers FORBIDDEN, however the request was made.
 *
 * The check here still matters for a different reason: it avoids firing
 * queries that are certain to be refused, and shows a clear message instead.
 */
export function AdminView() {
  const current = useCurrentUser();
  if (current.status !== "ready") {
    return <LoadingRows />;
  }
  if (current.user.role !== "admin") {
    return (
      <EmptyState title="Admins only">
        This page is for LendLoop admins. Nothing was loaded.
      </EmptyState>
    );
  }
  return <AdminPanels />;
}

function AdminPanels() {
  const loans = useUserQuery(api.loans.listAll);
  const tools = useUserQuery(api.tools.list, {});
  const people = useUserQuery(api.users.listForAdmin);
  const events = useUserQuery(api.automationEvents.recentEvents);
  const today = useToday();

  return (
    <>
      <PageHeading title="Admin">
        Oversee the board. You see names here, never anyone&apos;s email.
      </PageHeading>
      <AdminTabs
        loans={loans}
        tools={tools}
        people={people}
        events={events}
        today={today}
      />
    </>
  );
}

const tabId = (id: AdminTabId) => `admin-tab-${id}`;
const PANEL_ID = "admin-panel";

/**
 * The four parts of the admin page, one at a time.
 *
 * They used to be stacked on one page, which put the automation list (the
 * part that answers "is anything wrong?") below every loan. Now Automation
 * is the tab the page opens on, and its tab shows a red count whenever
 * something needs attention, so that is visible from any tab.
 *
 * All four queries stay subscribed whichever tab is open: the counts on the
 * tabs come from them, and switching tabs is instant.
 *
 * Standard tab behaviour for the keyboard: one tab stop for the row, arrow
 * keys (and Home / End) move between tabs.
 */
export function AdminTabs({
  loans,
  tools,
  people,
  events,
  today,
  initialTab = "automation",
}: {
  loans: AdminLoan[] | undefined;
  tools: BoardTool[] | undefined;
  people: AdminPerson[] | undefined;
  events: AutomationEventRow[] | undefined;
  today: string | null;
  initialTab?: AdminTabId;
}) {
  const [tab, setTab] = useState<AdminTabId>(initialTab);

  const open = events === undefined ? 0 : needsAttention(events).length;
  const listCount = (rows: unknown[] | undefined) =>
    rows === undefined ? undefined : countLabel(rows.length, LIST_LIMIT);
  // undefined: nothing to show yet (still loading, or nothing open).
  const counts: Record<AdminTabId, string | undefined> = {
    automation: open === 0 ? undefined : countLabel(open, OPEN_PROBLEMS_LIMIT),
    loans: listCount(loans),
    listings: listCount(tools),
    people: listCount(people),
  };

  return (
    <div className="space-y-5">
      {/* Scrolls sideways on narrow screens instead of wrapping. */}
      <div
        role="tablist"
        aria-label="Admin sections"
        className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:px-0"
        onKeyDown={(event) => {
          const next = nextTab(tab, event.key);
          if (next !== null) {
            event.preventDefault();
            setTab(next);
            document.getElementById(tabId(next))?.focus();
          }
        }}
      >
        {ADMIN_TABS.map(({ id, label }) => {
          const selected = id === tab;
          const count = counts[id];
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={tabId(id)}
              aria-selected={selected}
              aria-controls={PANEL_ID}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTab(id)}
              className={`inline-flex min-h-9 shrink-0 items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
                selected
                  ? "border-emerald-600 bg-emerald-600 text-white"
                  : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
              }`}
            >
              {label}
              {count !== undefined &&
                (id === "automation" ? (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs leading-5 font-semibold text-white">
                    {count}
                    <span className="sr-only"> need attention</span>
                  </span>
                ) : (
                  <span className="text-xs tabular-nums opacity-70">{count}</span>
                ))}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={tabId(tab)}
        tabIndex={0}
        className="rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-600"
      >
        {tab === "automation" && (
          <AutomationPanel events={events} today={today} />
        )}
        {tab === "loans" && <AdminLoans loans={loans} today={today} />}
        {tab === "listings" && <AdminListings tools={tools} />}
        {tab === "people" && <AdminPeople people={people} />}
      </div>
    </div>
  );
}

/** Singular and plural of what a list holds: ["loan", "loans"]. */
type Nouns = readonly [string, string];

/** The search box above a list. The label is also the placeholder. */
function SearchBox({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="sr-only">{label}</span>
      <input
        type="search"
        value={value}
        placeholder={label}
        autoComplete="off"
        spellCheck={false}
        maxLength={100}
        onChange={(event) => onChange(event.target.value)}
        className={fieldClass}
      />
    </label>
  );
}

/** "11–20 of 37 loans", with Previous and Next when there is another page. */
function Pager({
  view,
  nouns,
  onPage,
}: {
  view: { page: number; pageCount: number; first: number; last: number; total: number };
  nouns: Nouns;
  onPage: (page: number) => void;
}) {
  return (
    <nav
      aria-label={`Pages of ${nouns[1]}`}
      className="flex flex-wrap items-center justify-between gap-3"
    >
      <p className={mutedClass} aria-live="polite">
        {view.total === 1
          ? `1 ${nouns[0]}`
          : `${view.first}–${view.last} of ${view.total} ${nouns[1]}`}
      </p>
      {view.pageCount > 1 && (
        <div className="flex items-center gap-2">
          <Button
            disabled={view.page === 1}
            onClick={() => onPage(view.page - 1)}
          >
            Previous
          </Button>
          <span className={mutedClass}>
            Page {view.page} of {view.pageCount}
          </span>
          <Button
            disabled={view.page === view.pageCount}
            onClick={() => onPage(view.page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </nav>
  );
}

/**
 * A list shown a page at a time, with an optional search box.
 *
 * Both work in the browser, over the rows the server already sent: typing
 * narrows the list as you type, and nothing typed is sent anywhere. The
 * server sends at most `cap` rows (the newest), so that is also all that can
 * be searched; when a list is that long, it says so underneath.
 */
function PagedList<Row>({
  rows,
  nouns,
  cap,
  search,
  children,
}: {
  rows: Row[];
  nouns: Nouns;
  cap: number;
  search?: {
    label: string;
    /** The texts of a row that the search looks in. */
    fields: (row: Row) => (string | null | undefined)[];
  };
  children: (row: Row) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const top = useRef<HTMLDivElement>(null);

  const matching =
    search === undefined
      ? rows
      : rows.filter((row) => matchesSearch(search.fields(row), query));
  // paginate corrects the page if the list has shrunk since it was chosen.
  const view = paginate(matching, page);
  const applySearch = (value: string) => {
    setQuery(value);
    setPage(1);
  };

  return (
    <div ref={top} className="scroll-mt-4 space-y-3">
      {search && (
        <SearchBox value={query} label={search.label} onChange={applySearch} />
      )}
      {view.total === 0 ? (
        <div className={`${cardClass} space-y-3 text-center`}>
          <p className="text-sm">
            No {nouns[1]} match “{query.trim()}”.
          </p>
          <Button onClick={() => applySearch("")}>Clear search</Button>
        </div>
      ) : (
        <>
          <ul className="space-y-3">{view.rows.map((row) => children(row))}</ul>
          <Pager
            view={view}
            nouns={nouns}
            onPage={(next) => {
              setPage(next);
              // A new page starts at its top, not wherever the button was.
              top.current?.scrollIntoView({ block: "nearest" });
            }}
          />
        </>
      )}
      {isCapped(rows.length, cap) && (
        <p className={mutedClass}>
          {search ? "Search and pages cover" : "Pages cover"} the newest {cap}{" "}
          {nouns[1]}. Older ones are not on this page.
        </p>
      )}
    </div>
  );
}

export function AdminLoans({
  loans,
  today,
}: {
  loans: AdminLoan[] | undefined;
  today: string | null;
}) {
  if (loans === undefined || today === null) {
    return <LoadingRows rows={2} />;
  }
  if (loans.length === 0) {
    return <EmptyState title="No loans yet" />;
  }
  return (
    // Most urgent first (overdue, then waiting, then the rest), so the first
    // page is the one that matters.
    <PagedList
      rows={byUrgency(loans, today)}
      nouns={["loan", "loans"]}
      cap={LIST_LIMIT}
      search={{
        label: "Search loans by tool, person or status",
        fields: (loan) => [
          loan.toolName ?? "Removed listing",
          loan.ownerName,
          loan.borrowerName,
          LOAN_STATUS[loan.status].label,
        ],
      }}
    >
      {(loan) => (
        <LoanCard
          key={loan._id}
          toolName={loan.toolName}
          people={`${loan.ownerName} → ${loan.borrowerName}`}
          startDate={loan.startDate}
          endDate={loan.endDate}
          status={loan.status}
          today={today}
          note={
            loan.status === "cancelled"
              ? cancelledNote(loan.cancelledBy, "admin", {})
              : undefined
          }
          activity={describeAll(loan.activity, { viewer: "admin", today })}
        />
      )}
    </PagedList>
  );
}

/**
 * The Automation tab: what the notifications, reminders and n8n runs did.
 * This is where "nothing fails silently" ends up: a failed run of a workflow
 * would otherwise be visible only inside n8n.
 *
 * Two parts, so one look answers "is anything still wrong?".
 *
 *   Needs attention  what failed and has not been delivered since. The
 *                    heading always shows a count or "All clear". Never
 *                    filtered or paged: it is the alert.
 *   History          every recent event, newest first, with a filter per
 *                    outcome and pages.
 *
 * Which rows need attention, and each row's outcome, are decided by the
 * server. The filter and the pages only choose which of the rows to draw.
 */
export function AutomationPanel({
  events,
  today,
}: {
  events: AutomationEventRow[] | undefined;
  today: string | null;
}) {
  if (events === undefined || today === null) {
    return <LoadingRows rows={2} />;
  }
  const attention = needsAttention(events);
  const open = attention.length;
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          Needs attention
          <Badge tone={open > 0 ? "red" : "green"}>
            {open === 0 ? "All clear" : countLabel(open, OPEN_PROBLEMS_LIMIT)}
          </Badge>
        </h4>
        {open === 0 ? (
          <p className={mutedClass}>Nothing is waiting to be fixed.</p>
        ) : (
          <EventRows rows={attention} today={today} />
        )}
      </div>
      <AutomationHistory events={events} today={today} />
    </div>
  );
}

function AutomationHistory({
  events,
  today,
}: {
  events: AutomationEventRow[];
  today: string;
}) {
  const [filter, setFilter] = useState<AutomationFilter>("all");
  const [page, setPage] = useState(1);
  const top = useRef<HTMLDivElement>(null);

  const log = newestFirst(events);
  const counts = countByFilter(log);
  const view = paginate(filterRows(log, filter), page);

  return (
    <div ref={top} className="scroll-mt-4 space-y-3">
      <div className="space-y-1">
        <h4 className="text-sm font-semibold">History</h4>
        <p className={mutedClass}>
          Every recent notification, reminder and failed n8n run, newest
          first.
        </p>
      </div>
      {/* Neutral colours, so these read as filters and not as more tabs. */}
      <div
        role="group"
        aria-label="Filter the history by outcome"
        className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:px-0"
      >
        {AUTOMATION_FILTERS.map(({ id, label }) => {
          const active = id === filter;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setFilter(id);
                setPage(1);
              }}
              className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
                active
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                  : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
              }`}
            >
              {label}
              <span className="tabular-nums opacity-70">{counts[id]}</span>
            </button>
          );
        })}
      </div>
      {view.total === 0 ? (
        <p className={`${cardClass} ${mutedClass}`}>
          {events.length === 0
            ? "Nothing has been sent yet."
            : "Nothing with this outcome."}
        </p>
      ) : (
        <>
          <EventRows rows={view.rows} today={today} muted />
          <Pager
            view={view}
            nouns={["event", "events"]}
            onPage={(next) => {
              setPage(next);
              top.current?.scrollIntoView({ block: "nearest" });
            }}
          />
        </>
      )}
      {isCapped(events.length, AUTOMATION_LOG_LIMIT) && (
        <p className={mutedClass}>
          The filters and pages cover the newest {AUTOMATION_LOG_LIMIT}{" "}
          events. Older ones are not on this page.
        </p>
      )}
    </div>
  );
}

function EventRows({
  rows,
  today,
  muted = false,
}: {
  rows: AutomationEventRow[];
  today: string;
  muted?: boolean;
}) {
  return (
    <ul
      className={`${cardClass} divide-y divide-zinc-200 text-sm dark:divide-zinc-800 ${
        muted ? "text-zinc-600 dark:text-zinc-400" : ""
      }`}
    >
      {rows.map((row) => {
        const badge = rowBadge(row);
        return (
          <li
            key={row._id}
            className="flex flex-wrap items-start justify-between gap-2 py-2 first:pt-0 last:pb-0"
          >
            <span className="min-w-0 break-words">
              {describeRow(row, today)}
            </span>
            <Badge tone={badge.tone}>{badge.label}</Badge>
          </li>
        );
      })}
    </ul>
  );
}

export function AdminListings({ tools }: { tools: BoardTool[] | undefined }) {
  if (tools === undefined) {
    return <LoadingRows rows={2} />;
  }
  if (tools.length === 0) {
    return <EmptyState title="No listings yet" />;
  }
  return (
    <PagedList
      rows={tools}
      nouns={["listing", "listings"]}
      cap={LIST_LIMIT}
      search={{
        label: "Search listings by tool, owner or category",
        fields: (tool) => [
          tool.name,
          tool.ownerName,
          CATEGORY_LABELS[tool.category],
        ],
      }}
    >
      {(tool) => <AdminListingRow key={tool._id} tool={tool} />}
    </PagedList>
  );
}

function AdminListingRow({ tool }: { tool: BoardTool }) {
  const removeTool = useMutation(api.tools.remove);
  const remove = useAsyncAction();
  const [confirming, setConfirming] = useState(false);

  return (
    <li
      className={`${cardClass} flex flex-wrap items-center justify-between gap-3`}
    >
      <div className="min-w-0">
        <p className="font-medium break-words">{tool.name}</p>
        <p className={mutedClass}>
          {CATEGORY_LABELS[tool.category]} · {tool.ownerName}
        </p>
      </div>
      <Button
        variant="danger"
        onClick={() => {
          remove.clearError();
          setConfirming(true);
        }}
      >
        Remove listing
      </Button>
      <ConfirmDialog
        open={confirming}
        title={`Remove “${tool.name}”?`}
        confirmLabel="Remove listing"
        pendingLabel="Removing…"
        pending={remove.pending !== null}
        error={remove.error}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          remove.run("remove", () => removeTool({ toolId: tool._id }))
        }
      >
        This takes {tool.ownerName}&apos;s listing off the board for good and
        cancels any pending requests for it. A tool that is out on loan
        can&apos;t be removed until it is marked returned.
      </ConfirmDialog>
    </li>
  );
}

export function AdminPeople({
  people,
}: {
  people: AdminPerson[] | undefined;
}) {
  if (people === undefined) {
    return <LoadingRows rows={2} />;
  }
  if (people.length === 0) {
    return <EmptyState title="Nobody has signed up yet" />;
  }
  return (
    <PagedList
      rows={people}
      nouns={["person", "people"]}
      cap={LIST_LIMIT}
      search={{
        label: "Search people by name",
        fields: (person) => [
          person.name,
          person.role === "admin" ? "admin" : null,
          person.trustedLender ? "trusted lender" : null,
        ],
      }}
    >
      {(person) => <AdminPersonRow key={person._id} person={person} />}
    </PagedList>
  );
}

function AdminPersonRow({ person }: { person: AdminPerson }) {
  const setTrusted = useMutation(api.users.setTrustedLender);
  const action = useAsyncAction();
  const next = !person.trustedLender;

  return (
    <li className={`${cardClass} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            <span className="break-words">{person.name}</span>
            {person.role === "admin" && <Badge tone="gray">Admin</Badge>}
            {person.trustedLender && <Badge tone="blue">Trusted Lender</Badge>}
          </p>
          <p className={mutedClass}>
            {person.toolCount === 1
              ? "1 tool listed"
              : `${person.toolCount} tools listed`}
          </p>
        </div>
        <Button
          pending={action.pending !== null}
          pendingLabel="Saving…"
          onClick={() =>
            // targetUserId is the person being marked. Who is doing the
            // marking, and whether they may, is decided by the server.
            action.run("trust", () =>
              setTrusted({ targetUserId: person._id, trusted: next }),
            )
          }
        >
          {next ? "Mark as Trusted Lender" : "Remove Trusted Lender"}
        </Button>
      </div>
      <InlineError message={action.error} />
    </li>
  );
}
