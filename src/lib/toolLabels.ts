import type { FunctionArgs } from "convex/server";
import type { api } from "../../convex/_generated/api";

// The category and condition unions are derived from the server's argument
// validators (via the generated API types) instead of being retyped here.
// Because the label maps are `Record<...>`, adding a category to the schema
// without adding its label is a type error, so the two cannot drift apart.
type CreateToolArgs = FunctionArgs<typeof api.tools.create>;

export type ToolCategory = CreateToolArgs["category"];
export type ToolCondition = CreateToolArgs["condition"];

export const CATEGORY_LABELS: Record<ToolCategory, string> = {
  power_tools: "Power tools",
  garden: "Garden",
  kitchen: "Kitchen",
  camping: "Camping",
  cleaning: "Cleaning",
  other: "Other",
};

export const CONDITION_LABELS: Record<ToolCondition, string> = {
  new: "New",
  good: "Good",
  fair: "Fair",
  worn: "Worn",
};

export const TOOL_CATEGORIES = Object.keys(CATEGORY_LABELS) as ToolCategory[];
export const TOOL_CONDITIONS = Object.keys(CONDITION_LABELS) as ToolCondition[];
