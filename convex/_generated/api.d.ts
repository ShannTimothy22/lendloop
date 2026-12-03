/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as automationEvents from "../automationEvents.js";
import type * as dates from "../dates.js";
import type * as functions from "../functions.js";
import type * as hmac from "../hmac.js";
import type * as http from "../http.js";
import type * as limits from "../limits.js";
import type * as loanStatus from "../loanStatus.js";
import type * as loans from "../loans.js";
import type * as notifications from "../notifications.js";
import type * as reminders from "../reminders.js";
import type * as setup from "../setup.js";
import type * as tools from "../tools.js";
import type * as users from "../users.js";
import type * as views from "../views.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  automationEvents: typeof automationEvents;
  dates: typeof dates;
  functions: typeof functions;
  hmac: typeof hmac;
  http: typeof http;
  limits: typeof limits;
  loanStatus: typeof loanStatus;
  loans: typeof loans;
  notifications: typeof notifications;
  reminders: typeof reminders;
  setup: typeof setup;
  tools: typeof tools;
  users: typeof users;
  views: typeof views;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
