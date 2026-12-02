import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import type { Tone } from "@/components/ui/Badge";

// Derived from the server's return type, so a new status without a label is a
// type error here.
export type LoanStatus = FunctionReturnType<
  typeof api.loans.myRequests
>[number]["status"];

export const LOAN_STATUS: Record<LoanStatus, { label: string; tone: Tone }> = {
  requested: { label: "Pending", tone: "amber" },
  approved: { label: "Approved", tone: "green" },
  declined: { label: "Declined", tone: "red" },
  cancelled: { label: "Cancelled", tone: "gray" },
  returned: { label: "Returned", tone: "blue" },
};
