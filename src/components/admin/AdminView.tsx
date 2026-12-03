"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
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
      <AdminSection title="All loans">
        <AdminLoans loans={loans} today={today} />
      </AdminSection>
      <AdminSection title="Automation">
        <AutomationProblems problems={problems} today={today} />
      </AdminSection>
      <AdminSection title="Listings">
        <AdminListings tools={tools} />
      </AdminSection>
      <AdminSection title="People">
        <AdminPeople people={people} />
      </AdminSection>
    </>
  );
}

function AdminSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h3 className="text-lg font-semibold">{title}</h3>
      {children}
    </section>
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
    <ul className="space-y-3">
      {byUrgency(loans, today).map((loan) => (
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
      ))}
    </ul>
  );
}

/**
 * The most the server lists under "needs attention" (OPEN_LIST_LIMIT in
 * convex/automationEvents.ts). At that many, the count is shown as "20+".
 */
const OPEN_LIST_LIMIT = 20;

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
            {open === 0
              ? "All clear"
              : open >= OPEN_LIST_LIMIT
                ? `${OPEN_LIST_LIMIT}+`
                : open}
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
    <ul className="space-y-3">
      {tools.map((tool) => (
        <AdminListingRow key={tool._id} tool={tool} />
      ))}
    </ul>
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
    <ul className="space-y-3">
      {people.map((person) => (
        <AdminPersonRow key={person._id} person={person} />
      ))}
    </ul>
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
