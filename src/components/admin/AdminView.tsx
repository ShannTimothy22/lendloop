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
import { LoanCard, byUrgency, isOverdue } from "@/components/loans/LoanCard";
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
import { CATEGORY_LABELS } from "@/lib/toolLabels";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { useToday } from "@/lib/useToday";

export type AdminLoan = FunctionReturnType<typeof api.loans.listAll>[number];
export type AdminPerson = FunctionReturnType<
  typeof api.users.listForAdmin
>[number];

/**
 * The admin page.
 *
 * The role check below decides what to DRAW, and the Admin link in the
 * navigation is hidden for non-admins, but neither is what keeps this data
 * private. This file is shipped to every browser, and `current.user.role` is
 * just a value in the page's memory that anyone can change in dev tools. What
 * stops a regular user is on the server: loans.listAll and users.listForAdmin
 * are adminQuery, setTrustedLender is adminMutation, and tools.remove checks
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
  const today = useToday();

  return (
    <>
      <PageHeading title="Admin">
        Oversee the board. You see names here, never anyone&apos;s email.
      </PageHeading>
      <AdminSection title="All loans">
        <AdminLoans loans={loans} today={today} />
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
      {byUrgency(loans).map((loan) => (
        <LoanCard
          key={loan._id}
          toolName={loan.toolName}
          people={`${loan.ownerName} → ${loan.borrowerName}`}
          startDate={loan.startDate}
          endDate={loan.endDate}
          status={loan.status}
          overdue={isOverdue(loan, today)}
        />
      ))}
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
