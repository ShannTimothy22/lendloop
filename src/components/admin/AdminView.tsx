"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState, type ReactNode } from "react";
import { api } from "../../../convex/_generated/api";
import { LIST_LIMIT, OPEN_PROBLEMS_LIMIT } from "../../../convex/limits";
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
  mutedClass,
} from "@/components/ui/States";
import {
  ADMIN_TABS,
  PREVIEW_ROWS,
  countLabel,
  isCapped,
  nextTab,
  previewRows,
  type AdminTabId,
} from "@/lib/adminLists";
import {
  describeAll,
  describeProblem,
  problemBadge,
  splitProblems,
} from "@/lib/automationLabels";
import { cancelledNote } from "@/lib/loanLabels";
import { CATEGORY_LABELS } from "@/lib/toolLabels";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { useToday } from "@/lib/useToday";

export type AdminLoan = FunctionReturnType<typeof api.loans.listAll>[number];
export type AdminPerson = FunctionReturnType<
  typeof api.users.listForAdmin
>[number];
export type AutomationProblem = FunctionReturnType<
  typeof api.automationEvents.recentProblems
>[number];

/**
 * The admin page.
 *
 * The role check below decides what to DRAW, and the Admin link in the
 * navigation is hidden for non-admins, but neither is what keeps this data
 * private. This file is shipped to every browser, and `current.user.role` is
 * just a value in the page's memory that anyone can change in dev tools. What
 * stops a regular user is on the server: loans.listAll, users.listForAdmin
 * and automationEvents.recentProblems are adminQuery, setTrustedLender is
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
  const problems = useUserQuery(api.automationEvents.recentProblems);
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
        problems={problems}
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
  problems,
  today,
  initialTab = "automation",
}: {
  loans: AdminLoan[] | undefined;
  tools: BoardTool[] | undefined;
  people: AdminPerson[] | undefined;
  problems: AutomationProblem[] | undefined;
  today: string | null;
  initialTab?: AdminTabId;
}) {
  const [tab, setTab] = useState<AdminTabId>(initialTab);

  const open =
    problems === undefined ? 0 : splitProblems(problems).attention.length;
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
          <AutomationProblems problems={problems} today={today} />
        )}
        {tab === "loans" && <AdminLoans loans={loans} today={today} />}
        {tab === "listings" && <AdminListings tools={tools} />}
        {tab === "people" && <AdminPeople people={people} />}
      </div>
    </div>
  );
}

/**
 * A list that starts with its first rows and a "Show all" button, so a long
 * list does not turn the tab into pages of scrolling.
 *
 * The server sends at most LIST_LIMIT rows and there is no pagination. When
 * a list is that long, it says so here: the rows below may not be everything.
 */
function PreviewList<Row>({
  rows,
  noun,
  children,
}: {
  rows: Row[];
  /** What the rows are, in the plural: "loans". */
  noun: string;
  children: (row: Row) => ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);
  const { shown, hidden } = previewRows(rows, showAll);
  // The button stays after "Show all", to fold the list again.
  const canToggle = hidden > 0 || (showAll && rows.length > PREVIEW_ROWS + 1);
  return (
    <div className="space-y-3">
      <ul className="space-y-3">{shown.map((row) => children(row))}</ul>
      {canToggle && (
        <div className="flex justify-center">
          <Button aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll ? "Show fewer" : `Show all ${rows.length} ${noun}`}
          </Button>
        </div>
      )}
      {isCapped(rows.length, LIST_LIMIT) && (
        <p className={mutedClass}>
          These are the newest {LIST_LIMIT} {noun}. Older ones are not listed on
          this page.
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
    // Most urgent first (overdue, then waiting, then the rest), so the rows
    // shown before "Show all" are the ones that matter.
    <PreviewList rows={byUrgency(loans, today)} noun="loans">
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
    </PreviewList>
  );
}

/**
 * Notifications, reminders and n8n runs that did not go to plan. This is
 * where "nothing fails silently" ends up: a failed run of a workflow would
 * otherwise be visible only inside n8n.
 *
 * Two groups, so one look answers "is anything still wrong?". "Needs
 * attention" is what failed and has not been delivered since; its heading
 * always shows a count or "All clear". "History" is what settled: delivered
 * on a later attempt, or skipped for a reason about a person's own account.
 * Which group a row is in is decided by the server.
 */
export function AutomationProblems({
  problems,
  today,
}: {
  problems: AutomationProblem[] | undefined;
  today: string | null;
}) {
  if (problems === undefined || today === null) {
    return <LoadingRows rows={2} />;
  }
  const { attention, history } = splitProblems(problems);
  const open = attention.length;
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          Needs attention
          <Badge tone={open > 0 ? "red" : "green"}>
            {open === 0 ? "All clear" : countLabel(open, OPEN_PROBLEMS_LIMIT)}
          </Badge>
        </h4>
        {open === 0 ? (
          <p className={mutedClass}>
            Nothing is waiting to be fixed. Every notification and reminder
            was either sent or is listed under history.
          </p>
        ) : (
          <ProblemRows problems={attention} today={today} />
        )}
      </div>
      {history.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">History</h4>
          <p className={mutedClass}>
            No action needed: delivered on a later attempt, or not sent for a
            reason only the person concerned can fix.
          </p>
          <ProblemRows problems={history} today={today} muted />
        </div>
      )}
    </div>
  );
}

function ProblemRows({
  problems,
  today,
  muted = false,
}: {
  problems: AutomationProblem[];
  today: string;
  muted?: boolean;
}) {
  return (
    <ul
      className={`${cardClass} divide-y divide-zinc-200 text-sm dark:divide-zinc-800 ${
        muted ? "text-zinc-600 dark:text-zinc-400" : ""
      }`}
    >
      {problems.map((problem) => {
        const badge = problemBadge(problem);
        return (
          <li
            key={problem._id}
            className="flex flex-wrap items-start justify-between gap-2 py-2 first:pt-0 last:pb-0"
          >
            <span className="min-w-0 break-words">
              {describeProblem(problem, today)}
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
    <PreviewList rows={tools} noun="listings">
      {(tool) => <AdminListingRow key={tool._id} tool={tool} />}
    </PreviewList>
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
    <PreviewList rows={people} noun="people">
      {(person) => <AdminPersonRow key={person._id} person={person} />}
    </PreviewList>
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
