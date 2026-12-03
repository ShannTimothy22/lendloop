// Limits the server enforces. This file has no server imports on purpose, so
// the browser can import the same numbers without pulling any Convex function
// code into the client bundle.
//
// The server is the authority. The client only uses these to stop the user
// typing too much, or to say "200+" when a list may have been cut off; that
// is a convenience, not a control.
export const TOOL_NAME_MAX = 80;
export const TOOL_DESCRIPTION_MAX = 500;

/** Longest loan, counting both the start and the end day. */
export const MAX_LOAN_DAYS = 30;

/**
 * The most rows a list query returns (tools, loans, people): the newest ones.
 * There is no pagination, so a list this long may be incomplete, and the
 * Admin page says so.
 */
export const LIST_LIMIT = 200;

/** The most open problems the admin's automation list returns. */
export const OPEN_PROBLEMS_LIMIT = 20;

/** The most rows that list returns in all, open problems included. */
export const AUTOMATION_LOG_LIMIT = 200;
