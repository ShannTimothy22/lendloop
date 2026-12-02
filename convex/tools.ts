import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  fail,
  publicQuery,
  requireToolOwner,
  requireToolOwnerOrAdmin,
  userMutation,
} from "./functions";
import { TOOL_DESCRIPTION_MAX, TOOL_NAME_MAX } from "./limits";
import { transitionLoan, type OPEN_LOAN_STATUSES } from "./loanStatus";
import { toolCategoryValidator, toolConditionValidator } from "./schema";

const PUBLIC_LIST_LIMIT = 100;

/**
 * The only unauthenticated function in the app: what the public landing page
 * shows. Data minimization is enforced twice:
 *
 *   1. The handler builds each result by explicit projection, so owner,
 *      description, condition and ids are never put on the wire.
 *   2. The `returns` validator is a strict object of { name, category }.
 *      Convex throws if a handler returns any extra field, so a future edit
 *      that returns whole documents fails loudly instead of leaking.
 *
 * (Once loans exist this will also filter to tools that are available.)
 */
export const listPublic = publicQuery({
  args: {},
  returns: v.array(
    v.object({
      name: v.string(),
      category: toolCategoryValidator,
    }),
  ),
  handler: async (ctx) => {
    // Bounded read: an anonymous caller cannot make us scan the whole table.
    const tools = await ctx.db
      .query("tools")
      .order("desc")
      .take(PUBLIC_LIST_LIMIT);
    return tools.map((tool) => ({ name: tool.name, category: tool.category }));
  },
});

/**
 * List a tool. There is no ownerId argument: the owner is always the
 * authenticated caller (ctx.user), so nobody can create a listing in someone
 * else's name. Sending an ownerId is rejected by the args validator.
 */
export const create = userMutation({
  args: {
    name: v.string(),
    category: toolCategoryValidator,
    condition: toolConditionValidator,
    description: v.string(),
  },
  returns: v.id("tools"),
  handler: async (ctx, args) => {
    return await ctx.db.insert("tools", {
      ownerId: ctx.user._id,
      category: args.category,
      condition: args.condition,
      ...cleanToolText(args),
    });
  },
});

/**
 * Edit a listing. Owner only: an admin can take a listing down but cannot
 * rewrite what someone else is offering. ownerId is not an argument and is
 * not in the patch, so a listing can never be moved to another user.
 */
export const update = userMutation({
  args: {
    toolId: v.id("tools"),
    name: v.string(),
    category: toolCategoryValidator,
    condition: toolConditionValidator,
    description: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tool = await requireToolOwner(ctx, args.toolId);
    await ctx.db.patch("tools", tool._id, {
      category: args.category,
      condition: args.condition,
      ...cleanToolText(args),
    });
    return null;
  },
});

/**
 * Remove a listing: its owner, or an admin.
 *
 * A tool with open loans cannot simply disappear, because other people are
 * relying on it:
 *   - An APPROVED loan blocks removal for everyone, admins included. The tool
 *     is physically with a borrower; it has to be marked returned first, or
 *     the loan would stop being tracked.
 *   - A REQUESTED loan blocks the owner (they should decline it, which tells
 *     the borrower). An admin removing a listing is moderation, so their
 *     removal cancels pending requests, through transitionLoan like every
 *     other status change, so those borrowers are notified too.
 *
 * Closed loans (declined, cancelled, returned) are kept as history and do not
 * block removal; queries show their tool as removed.
 */
export const remove = userMutation({
  args: { toolId: v.id("tools") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tool = await requireToolOwnerOrAdmin(ctx, args.toolId);

    const approved = await openLoans(ctx, tool._id, "approved");
    if (approved.length > 0) {
      fail(
        "CONFLICT",
        "This tool is on loan. It can be removed once it is marked returned.",
      );
    }
    const requested = await openLoans(ctx, tool._id, "requested");
    if (requested.length > 0) {
      if (ctx.user.role !== "admin") {
        fail(
          "CONFLICT",
          "This tool has pending requests. Decline them before removing it.",
        );
      }
      for (const loan of requested) {
        await transitionLoan(ctx, loan, "cancelled");
      }
    }

    await ctx.db.delete("tools", tool._id);
    return null;
  },
});

function openLoans(
  ctx: MutationCtx,
  toolId: Id<"tools">,
  status: (typeof OPEN_LOAN_STATUSES)[number],
) {
  return ctx.db
    .query("loans")
    .withIndex("by_tool", (q) => q.eq("toolId", toolId).eq("status", status))
    .collect();
}

/**
 * Trims and size-checks the free-text fields of a tool. Validators check
 * types; this adds the limits. It runs on the server, for create and update
 * alike, because the client's form validation can be bypassed.
 */
function cleanToolText(args: { name: string; description: string }) {
  const name = args.name.trim();
  const description = args.description.trim();
  if (name.length < 1 || name.length > TOOL_NAME_MAX) {
    fail(
      "INVALID_INPUT",
      `Name must be between 1 and ${TOOL_NAME_MAX} characters.`,
    );
  }
  if (description.length > TOOL_DESCRIPTION_MAX) {
    fail(
      "INVALID_INPUT",
      `Description must be at most ${TOOL_DESCRIPTION_MAX} characters.`,
    );
  }
  return { name, description };
}
