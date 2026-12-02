"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import {
  BookedDates,
  describeAvailability,
} from "@/components/browse/ToolCard";
import { useUserQuery } from "@/components/CurrentUserProvider";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog, Dialog } from "@/components/ui/Dialog";
import {
  EmptyState,
  LoadingRows,
  PageHeading,
  cardClass,
  mutedClass,
} from "@/components/ui/States";
import { CATEGORY_LABELS, CONDITION_LABELS } from "@/lib/toolLabels";
import { useAsyncAction } from "@/lib/useAsyncAction";
import { useToday } from "@/lib/useToday";
import { ToolForm } from "./ToolForm";

export type MyListing = FunctionReturnType<
  typeof api.tools.myListings
>[number];

export function ListingsView() {
  // No user id is sent: the server returns the listings of whoever is
  // signed in.
  const listings = useUserQuery(api.tools.myListings);
  const today = useToday();
  const createTool = useMutation(api.tools.create);
  const [adding, setAdding] = useState(false);

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeading title="My listings">
          Tools you are lending. Neighbors see your name with them, never your
          email.
        </PageHeading>
        {!adding && (
          <Button variant="primary" onClick={() => setAdding(true)}>
            List a tool
          </Button>
        )}
      </div>

      {adding && (
        <section aria-label="List a tool" className={cardClass}>
          <ToolForm
            submitLabel="List tool"
            pendingLabel="Listing…"
            onSubmit={(values) => createTool(values)}
            onDone={() => setAdding(false)}
            onCancel={() => setAdding(false)}
          />
        </section>
      )}

      <ListingsList
        listings={listings}
        today={today}
        showEmptyAction={!adding}
        onAdd={() => setAdding(true)}
      />
    </>
  );
}

export function ListingsList({
  listings,
  today,
  showEmptyAction,
  onAdd,
}: {
  listings: MyListing[] | undefined;
  today: string | null;
  showEmptyAction: boolean;
  onAdd: () => void;
}) {
  if (listings === undefined || today === null) {
    return <LoadingRows />;
  }
  if (listings.length === 0) {
    return (
      <EmptyState
        title="You haven't listed anything yet"
        action={
          showEmptyAction ? (
            <Button variant="primary" onClick={onAdd}>
              List your first tool
            </Button>
          ) : undefined
        }
      >
        Got a drill or a tent gathering dust? Put it on the board.
      </EmptyState>
    );
  }
  return (
    <ul className="space-y-3">
      {listings.map((listing) => (
        <ListingRow key={listing._id} listing={listing} today={today} />
      ))}
    </ul>
  );
}

function ListingRow({ listing, today }: { listing: MyListing; today: string }) {
  const updateTool = useMutation(api.tools.update);
  const removeTool = useMutation(api.tools.remove);
  const remove = useAsyncAction();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const availability = describeAvailability(listing.bookedRanges, today);

  return (
    <li className={`${cardClass} space-y-3`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold break-words">{listing.name}</h3>
          <p className={mutedClass}>
            {CATEGORY_LABELS[listing.category]} ·{" "}
            {CONDITION_LABELS[listing.condition]} condition
          </p>
        </div>
        <Badge tone={availability.tone}>{availability.label}</Badge>
      </div>
      {listing.description && (
        <p className="text-sm break-words">{listing.description}</p>
      )}
      <BookedDates ranges={listing.bookedRanges} />

      <div className="flex flex-wrap justify-end gap-3">
        <Button onClick={() => setEditing(true)}>Edit</Button>
        <Button
          variant="danger"
          onClick={() => {
            remove.clearError();
            setConfirming(true);
          }}
        >
          Delete
        </Button>
      </div>

      <Dialog
        open={editing}
        onClose={() => setEditing(false)}
        title={`Edit “${listing.name}”`}
      >
        <ToolForm
          initial={{
            name: listing.name,
            category: listing.category,
            condition: listing.condition,
            description: listing.description,
          }}
          submitLabel="Save changes"
          pendingLabel="Saving…"
          onSubmit={(values) => updateTool({ toolId: listing._id, ...values })}
          onDone={() => setEditing(false)}
          onCancel={() => setEditing(false)}
        />
      </Dialog>

      {/* If the server refuses (pending requests, or the tool is on loan),
          the dialog stays open and shows the server's reason. */}
      <ConfirmDialog
        open={confirming}
        title={`Delete “${listing.name}”?`}
        confirmLabel="Delete listing"
        pendingLabel="Deleting…"
        pending={remove.pending !== null}
        error={remove.error}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          remove.run("remove", () => removeTool({ toolId: listing._id }))
        }
      >
        It will be taken off the board for good. A tool that has pending
        requests or is out on loan can&apos;t be deleted until those are
        settled.
      </ConfirmDialog>
    </li>
  );
}
