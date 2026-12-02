import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  fail,
  publicQuery,
  requireToolOwner,
  requireToolOwnerOrAdmin,
  userMutation,
  userQuery,
} from "./functions";
import { TOOL_DESCRIPTION_MAX, TOOL_NAME_MAX } from "./limits";
import { transitionLoan, type OPEN_LOAN_STATUSES } from "./loanStatus";
import { toolCategoryValidator, toolConditionValidator } from "./schema";
import {
  availabilityOf,
  availabilityValidator,
  bookedRangesByTool,
  dayRangeValidator,
  displayName,
  ownOpenRequestsByTool,
  ownRequestValidator,
  usersById,
} from "./views";

const PUBLIC_LIST_LIMIT = 100;
const LIST_LIMIT = 200;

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
 * "Available" means no approved, unreturned loan. Tools that are booked are
 * left out, and nothing about loans (dates, people) is exposed here at all.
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
    const booked = await bookedRangesByTool(ctx);
    return tools
      .filter((tool) => !booked.has(tool._id))
      .map((tool) => ({ name: tool.name, category: tool.category }));
  },
});

/**
 * The signed-in board: every tool with its availability, optionally filtered
 * by category.
 *
 * About the owner it returns a display name and the trusted badge, nothing
 * else: no email, no user id. `isMine` is computed here so the client can hide
 * "Request" on the caller's own tools without being told who owns the rest.
 * bookedRanges are dates only; who is borrowing is not part of a listing.
 * myOpenRequests is the one exception to "no people": it is the caller's own
 * open requests for the tool, so the card can say "you requested these days".
 * It is read by the caller's id from the session, so it can only ever contain
 * their own, and it too is just dates and a status.
 */
export const list = userQuery({
  args: { category: v.optional(toolCategoryValidator) },
  returns: v.array(
    v.object({
      _id: v.id("tools"),
      name: v.string(),
      category: toolCategoryValidator,
      condition: toolConditionValidator,
      description: v.string(),
      ownerName: v.string(),
      ownerTrusted: v.boolean(),
      isMine: v.boolean(),
      availability: availabilityValidator,
      bookedRanges: v.array(dayRangeValidator),
      myOpenRequests: v.array(ownRequestValidator),
    }),
  ),
  handler: async (ctx, args) => {
    const category = args.category;
    const tools =
      category === undefined
        ? await ctx.db.query("tools").order("desc").take(LIST_LIMIT)
        : await ctx.db
            .query("tools")
            .withIndex("by_category", (q) => q.eq("category", category))
            .order("desc")
            .take(LIST_LIMIT);
    const owners = await usersById(
      ctx,
      tools.map((tool) => tool.ownerId),
    );
    const booked = await bookedRangesByTool(ctx);
    const mine = await ownOpenRequestsByTool(ctx, ctx.user._id);

    return tools.map((tool) => {
      const owner = owners.get(tool.ownerId);
      const bookedRanges = booked.get(tool._id) ?? [];
      return {
        _id: tool._id,
        name: tool.name,
        category: tool.category,
        condition: tool.condition,
        description: tool.description,
        ownerName: displayName(owner),
        ownerTrusted: owner?.trustedLender ?? false,
        isMine: tool.ownerId === ctx.user._id,
        availability: availabilityOf(bookedRanges),
        bookedRanges,
        myOpenRequests: mine.get(tool._id) ?? [],
      };
    });
  },
});

/** The caller's own listings. "Mine" is ctx.user, not an argument. */
export const myListings = userQuery({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("tools"),
      name: v.string(),
      category: toolCategoryValidator,
      condition: toolConditionValidator,
      description: v.string(),
      availability: availabilityValidator,
      bookedRanges: v.array(dayRangeValidator),
    }),
  ),
  handler: async (ctx) => {
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", ctx.user._id))
      .order("desc")
      .take(LIST_LIMIT);
    const booked = await bookedRangesByTool(ctx);

    return tools.map((tool) => {
      const bookedRanges = booked.get(tool._id) ?? [];
      return {
        _id: tool._id,
        name: tool.name,
        category: tool.category,
        condition: tool.condition,
        description: tool.description,
        availability: availabilityOf(bookedRanges),
        bookedRanges,
      };
    });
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
        await transitionLoan(ctx, loan, "cancelled", "admin");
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
 * At least one character that is neither a separator (Unicode Z*: every kind
 * of space) nor a control, format or unassigned character (C*: zero-width
 * characters, direction marks, control codes). Such characters are fine
 * INSIDE a name, where emoji and some scripts need them; they just cannot be
 * all of it. This is not a complete defence against blank-looking names (a
 * few visible-category characters render as nothing); those are left to
 * moderation, i.e. an admin removing the listing.
 */
const HAS_VISIBLE_CHARACTER = /[^\p{Z}\p{C}]/u;

/**
 * Trims and checks the free-text fields of a tool. Validators check types;
 * this adds the limits. It runs on the server, for create and update alike,
 * because the client's form validation can be bypassed.
 *
 * The text itself is stored exactly as sent (after trimming): no escaping
 * and no stripping of markup. It is plain text, and making it safe to show
 * is the job of whatever renders it (React escapes it; an HTML email would
 * have to as well). Lengths are counted in UTF-16 units, the same as the
 * form's maxLength, so the two always agree.
 */
function cleanToolText(args: { name: string; description: string }) {
  const name = args.name.trim();
  const description = args.description.trim();
  // The name must have something to look at. trim() only removes whitespace;
  // zero-width spaces, joiners, direction marks and control characters are
  // not whitespace, so a name made only of them would pass a length check
  // and appear as a blank entry on the board and the public page.
  if (!HAS_VISIBLE_CHARACTER.test(name) || name.length > TOOL_NAME_MAX) {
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
