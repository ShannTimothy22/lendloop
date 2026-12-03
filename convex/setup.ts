// Helpers for the setup scripts (scripts/n8n-setup.mjs). Internal: they can
// only be run by someone with deploy access, with `npx convex run`.

import { v } from "convex/values";
import { internalQuery } from "./_generated/server";

/**
 * Where this deployment serves its HTTP endpoints (convex/http.ts): the
 * address n8n has to call. Convex provides it to functions as the built-in
 * environment variable CONVEX_SITE_URL, so the setup script asks the
 * deployment itself instead of parsing local env files.
 */
export const siteUrl = internalQuery({
  args: {},
  returns: v.string(),
  handler: async () => {
    const url = process.env.CONVEX_SITE_URL;
    if (!url) {
      throw new Error("CONVEX_SITE_URL is not available on this deployment.");
    }
    return url;
  },
});
