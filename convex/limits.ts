// Input size limits for tools. This file has no server imports on purpose, so
// the browser form can import the same numbers the server enforces without
// pulling any Convex function code into the client bundle.
//
// The server (convex/tools.ts) is the authority. The form only uses these to
// stop the user typing too much; it is a convenience, not a control.
export const TOOL_NAME_MAX = 80;
export const TOOL_DESCRIPTION_MAX = 500;

/** Longest loan, counting both the start and the end day. */
export const MAX_LOAN_DAYS = 30;
