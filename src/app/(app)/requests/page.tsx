import type { Metadata } from "next";
import { RequestsView } from "@/components/loans/RequestsView";

export const metadata: Metadata = { title: "My requests · LendLoop" };

export default function RequestsPage() {
  return <RequestsView />;
}
