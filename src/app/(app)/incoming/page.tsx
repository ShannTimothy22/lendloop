import type { Metadata } from "next";
import { IncomingView } from "@/components/loans/IncomingView";

export const metadata: Metadata = { title: "Incoming requests · LendLoop" };

export default function IncomingPage() {
  return <IncomingView />;
}
