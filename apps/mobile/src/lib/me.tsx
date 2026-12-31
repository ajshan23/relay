import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { api, type BranchSummary, type Counts, type Me } from "./api";
import { storage } from "./storage";

/** The signed-in person, their business and the branches they can reach. */
export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => api<Me>("/me") });
}

/** How many chats the branch has: unread, waiting for the team, theirs. */
export function useCounts(branchId: string | undefined) {
  return useQuery({
    queryKey: ["counts", branchId],
    queryFn: () => api<Counts>(`/conversations/counts?branch=${encodeURIComponent(branchId ?? "")}`),
    enabled: !!branchId,
  });
}

const BRANCH_KEY = "relay.branch";

type BranchChoice = { chosen: string | null; choose: (id: string) => void };
const BranchContext = createContext<BranchChoice | null>(null);

/** Everything in Relay shows one branch at a time; the phone remembers which. */
export function BranchProvider({ children }: { children: ReactNode }) {
  const [chosen, setChosen] = useState<string | null>(() => storage.getItem(BRANCH_KEY));
  const value = useMemo(
    () => ({
      chosen,
      choose: (id: string) => {
        setChosen(id);
        storage.setItem(BRANCH_KEY, id);
      },
    }),
    [chosen],
  );
  return <BranchContext.Provider value={value}>{children}</BranchContext.Provider>;
}

/** The branch on screen: the one chosen on this phone, or the first when that one isn't theirs any more. */
export function useBranch(): {
  branch: BranchSummary | undefined;
  branches: BranchSummary[];
  choose: (id: string) => void;
} {
  const choice = useContext(BranchContext);
  if (!choice) throw new Error("useBranch must be used inside <BranchProvider>");
  const branches = useMe().data?.branches ?? [];
  return {
    branches,
    branch: branches.find((b) => b.id === choice.chosen) ?? branches[0],
    choose: choice.choose,
  };
}
