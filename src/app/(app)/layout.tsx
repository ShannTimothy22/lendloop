import type { ReactNode } from "react";
import { AppShell } from "@/components/AppShell";

// Layout for the signed-in pages. "(app)" is a route group: it gives these
// pages a shared frame without adding anything to their URLs.
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
