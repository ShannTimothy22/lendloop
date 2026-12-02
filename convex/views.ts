// Shared read helpers for the list queries (tools.list, loans.incoming, ...).
// Nothing here is a Convex function; these only shape data for queries.

import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";

export const dayRangeValidator = v.object({
  startDate: v.string(),
  endDate: v.string(),
});

/**
 * "booked" means the tool has an approved loan that has not been returned.
 *
 * Availability is derived from loan status only, never from the current time.
 * A Convex query is re-run when the data it read changes, not when the clock
 * moves, so a status based on "today" would go stale at midnight without
 * anyone noticing. The booked date ranges are returned alongside, and the
 * client can say "on loan now" or "booked from the 20th" using its own clock.
 */
export const availabilityValidator = v.union(
  v.literal("available"),
  v.literal("booked"),
);

type DayRange = { startDate: string; endDate: string };

export function availabilityOf(bookedRanges: DayRange[]) {
  return bookedRanges.length > 0 ? ("booked" as const) : ("available" as const);
}

/**
 * Date ranges of approved (not yet returned) loans, per tool, earliest first.
 * One index range read, shared by every tool in the list. Only the dates are
 * kept: who is borrowing is not part of any tool listing.
 */
export async function bookedRangesByTool(
  ctx: QueryCtx,
): Promise<Map<Id<"tools">, DayRange[]>> {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_status", (q) => q.eq("status", "approved"))
    .collect();
  const byTool = new Map<Id<"tools">, DayRange[]>();
  for (const loan of approved) {
    const ranges = byTool.get(loan.toolId) ?? [];
    ranges.push({ startDate: loan.startDate, endDate: loan.endDate });
    byTool.set(loan.toolId, ranges);
  }
  for (const ranges of byTool.values()) {
    ranges.sort((a, b) => a.startDate.localeCompare(b.startDate));
  }
  return byTool;
}

export const ownRequestValidator = v.object({
  startDate: v.string(),
  endDate: v.string(),
  status: v.union(v.literal("requested"), v.literal("approved")),
});

type OwnRequest = DayRange & { status: "requested" | "approved" };

/**
 * The given user's own open requests (requested or approved), per tool,
 * earliest first. Read through the by_borrower index, so the only loans ever
 * loaded are that user's: other borrowers' requests cannot end up in the
 * result by mistake. Callers pass ctx.user._id, never an id from the client.
 */
export async function ownOpenRequestsByTool(
  ctx: QueryCtx,
  userId: Id<"users">,
): Promise<Map<Id<"tools">, OwnRequest[]>> {
  const mine = await ctx.db
    .query("loans")
    .withIndex("by_borrower", (q) => q.eq("borrowerId", userId))
    .collect();
  const byTool = new Map<Id<"tools">, OwnRequest[]>();
  for (const loan of mine) {
    if (loan.status !== "requested" && loan.status !== "approved") {
      continue;
    }
    const requests = byTool.get(loan.toolId) ?? [];
    requests.push({
      startDate: loan.startDate,
      endDate: loan.endDate,
      status: loan.status,
    });
    byTool.set(loan.toolId, requests);
  }
  for (const requests of byTool.values()) {
    requests.sort((a, b) => a.startDate.localeCompare(b.startDate));
  }
  return byTool;
}

/** Loads each distinct user once. */
export async function usersById(
  ctx: QueryCtx,
  ids: Iterable<Id<"users">>,
): Promise<Map<Id<"users">, Doc<"users">>> {
  const unique = [...new Set(ids)];
  const docs = await Promise.all(unique.map((id) => ctx.db.get("users", id)));
  const byId = new Map<Id<"users">, Doc<"users">>();
  docs.forEach((doc) => doc && byId.set(doc._id, doc));
  return byId;
}

/** Loads each distinct tool once. A removed tool is simply absent. */
export async function toolsById(
  ctx: QueryCtx,
  ids: Iterable<Id<"tools">>,
): Promise<Map<Id<"tools">, Doc<"tools">>> {
  const unique = [...new Set(ids)];
  const docs = await Promise.all(unique.map((id) => ctx.db.get("tools", id)));
  const byId = new Map<Id<"tools">, Doc<"tools">>();
  docs.forEach((doc) => doc && byId.set(doc._id, doc));
  return byId;
}

/**
 * The only thing queries expose about another user is a display name (and,
 * for lenders, the trusted badge). Email and tokenIdentifier never leave the
 * users table through a list query.
 */
export function displayName(user: Doc<"users"> | undefined): string {
  return user?.name ?? "Unknown neighbor";
}
