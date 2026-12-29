"use client";

import type { BusinessFacts, LearnErrorCode, LearnItem, LearnKind, StartStep } from "@relay/core/learn";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentStatus } from "@/components/agents/queries";
import { inBranch } from "@/components/contacts/queries";
import { useBranch } from "@/components/shell/branch-context";
import { api } from "@/lib/api";

/** A business's first day: what the agent is reading or has learned, and what's done so far. */

export type LearnRun = {
  id: string;
  kind: LearnKind;
  url: string | null;
  status: "queued" | "reading" | "thinking" | "ready" | "failed";
  items: Pick<LearnItem, "title" | "url" | "state">[];
  facts: BusinessFacts | null;
  errorCode: LearnErrorCode | null;
  error: string | null;
  createdAt: string;
};

export type Start = {
  run: LearnRun | null;
  /** What she knew before `run`, when that one failed. */
  before: LearnRun | null;
  agent: { id: string; name: string; status: AgentStatus; answerUnclaimed: boolean } | null;
  factsSourceId: string | null;
  /** The facts note as someone corrected it, or null while it's as Mira wrote it. */
  factsEdited: string | null;
  steps: Partial<Record<StartStep, string>>;
  whatsapp: boolean;
  /** The branch has a chat on its website. */
  website: boolean;
  /** There are old chats she could learn from, and nobody has started that yet. */
  oldChats: boolean;
  /** She has customers, and none of the ready-made automations have been touched. */
  readyMade: boolean;
  canManage: boolean;
  canCatalogue: boolean;
};

export const isWorking = (run: LearnRun | null | undefined) =>
  !!run && (run.status === "queued" || run.status === "reading" || run.status === "thinking");

export const startKey = (branch: string) => ["start", branch] as const;

export function useStart(enabled = true) {
  const branch = useBranch().branch.id;
  return useQuery({
    queryKey: startKey(branch),
    queryFn: () => api<Start>(inBranch("/start", branch)),
    enabled: !!branch && enabled,
    // Follow the reading closely while it happens.
    refetchInterval: (q) => (isWorking(q.state.data?.run) ? 900 : false),
  });
}

export function useStartActions() {
  const branch = useBranch().branch.id;
  const qc = useQueryClient();
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: startKey(branch) });
    void qc.invalidateQueries({ queryKey: ["agents", branch] });
  };
  return {
    refresh,
    learn: useMutation({
      mutationFn: (json: { kind: "website"; url: string } | { kind: "text"; text: string }) =>
        api(inBranch("/start/learn", branch), { method: "POST", json }),
      onSuccess: refresh,
    }),
    files: useMutation({
      mutationFn: (files: File[]) => {
        const form = new FormData();
        for (const f of files) form.append("file", f);
        return api(inBranch("/start/files", branch), { method: "POST", body: form });
      },
      onSuccess: refresh,
    }),
    stop: useMutation({
      mutationFn: () => api(inBranch("/start/stop", branch), { method: "POST" }),
      onSuccess: refresh,
    }),
    addServices: useMutation({
      mutationFn: (names: string[]) =>
        api<{ added: number }>(inBranch("/start/services", branch), { method: "POST", json: { names } }),
      onSuccess: refresh,
    }),
  };
}
