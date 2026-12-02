import { v } from "convex/values";
import {
  fail,
  publicQuery,
  requireToolOwner,
  userMutation,
} from "./functions";
import { toolCategoryValidator, toolConditionValidator } from "./schema";

export const TOOL_NAME_MAX = 80;
export const TOOL_DESCRIPTION_MAX = 500;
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
    // Validators check types; these checks add the size limits. They run on
    // the server because the client's form validation can be bypassed.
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

    return await ctx.db.insert("tools", {
      ownerId: ctx.user._id,
      name,
      category: args.category,
      condition: args.condition,
      description,
    });
  },
});

/** Remove a listing: allowed for its owner, or for an admin. */
export const remove = userMutation({
  args: { toolId: v.id("tools") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const tool = await requireToolOwner(ctx, args.toolId);
    await ctx.db.delete("tools", tool._id);
    return null;
  },
});
