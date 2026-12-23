import type { ReactNode } from "react";
import { DataProvider } from "@/components/inbox/live";
import { BranchProvider } from "@/components/shell/branch-context";
import { MeProvider } from "@/lib/me";

/** The first day has the whole screen: one thing at a time, without the app's menus around it. */
export default function StartLayout({ children }: { children: ReactNode }) {
  return (
    <MeProvider fallback={<div className="h-dvh bg-background" />}>
      <DataProvider>
        <BranchProvider>{children}</BranchProvider>
      </DataProvider>
    </MeProvider>
  );
}
