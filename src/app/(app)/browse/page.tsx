import type { Metadata } from "next";
import { BrowseView } from "@/components/browse/BrowseView";

export const metadata: Metadata = { title: "Browse tools · LendLoop" };

export default function BrowsePage() {
  return <BrowseView />;
}
