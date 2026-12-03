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

/** Who cancelled a loan, as the server reports it: a role, never a person. */
export type CancelledBy = NonNullable<
  FunctionReturnType<typeof api.loans.myRequests>[number]["cancelledBy"]
>;

/**
 * The sentence under a cancelled loan: who cancelled it, in the words of
 * whoever is reading.
 *
 *   viewer "borrower"  My requests: the reader is the borrower
 *   viewer "owner"     Incoming: the reader owns the tool
 *   viewer "admin"     the admin list: the reader is neither
 *
 * The reader's own action is "You ..."; the other party is called by the
 * display name already shown on the card. An admin is never named. Only an
 * approved booking can be cancelled by its owner, hence "booking" there.
 */
export function cancelledNote(
  cancelledBy: CancelledBy | undefined,
  viewer: "borrower" | "owner" | "admin",
  names: { owner?: string; borrower?: string },
): string {
  switch (cancelledBy) {
    case undefined:
      // Cancelled before this was recorded.
      return "This request was cancelled.";
    case "admin":
      return "Cancelled because an admin removed the listing.";
    case "borrower":
      if (viewer === "admin") return "Cancelled by the borrower.";
      return viewer === "borrower"
        ? "You cancelled this request."
        : `${names.borrower ?? "The borrower"} cancelled this request.`;
    case "owner":
      if (viewer === "admin") return "Cancelled by the owner.";
      return viewer === "owner"
        ? "You cancelled this booking."
        : `${names.owner ?? "The owner"} cancelled this booking.`;
  }
}
