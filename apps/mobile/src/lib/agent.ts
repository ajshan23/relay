import type { BookingRange } from "@relay/core/bookings";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { keys as inbox, query } from "./inbox";

/** A branch's AI agent, as on the website (apps/web/src/components/agents): the parts a phone is for. */

export type Agent = {
  id: string;
  name: string;
  role: string;
  /** testing: on the real number, answering only its testers. */
  status: "draft" | "live" | "paused" | "testing";
  /** Answers chats nobody picked up, or only what automations hand over. */
  answerUnclaimed: boolean;
  /** Only while the business is closed. */
  afterHours: boolean;
};

export type Agents = {
  agents: Agent[];
  knowledge: { ready: number; all: number };
  credits: { used: number; allowance: number; left: number };
  opening: { hours: BookingRange[] };
  canManage: boolean;
};

/** A question a customer asked and the agent found no answer to. */
export type Gap = { id: string; question: string; conversationId: string | null; createdAt: string };

/** An answer the team often gives, found in its own chats. */
export type Lesson = {
  id: string;
  question: string;
  answer: string;
  chats: number;
  flags: ("varies" | "old" | "differs")[];
  /** What the agent says today, when that's something else. */
  agentAnswer: string | null;
};

const keys = {
  all: (branch: string) => ["agent", branch] as const,
  gaps: (branch: string) => ["agent", branch, "gaps"] as const,
  lessons: (branch: string) => ["agent", branch, "lessons"] as const,
};

export function useAgents(branch: string, allowed = true) {
  return useQuery({
    queryKey: [...keys.all(branch), "overview"],
    queryFn: () => api<Agents>(`/agents${query({ branch })}`),
    enabled: allowed && !!branch,
  });
}

/** Pauses the agent, or puts it live and says who it answers. */
export function useAgentStatus(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...json
    }: {
      id: string;
      status: "live" | "paused";
      answerUnclaimed?: boolean;
      afterHours?: boolean;
    }) => api(`/agents/${id}/status${query({ branch })}`, { method: "POST", json }),
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: keys.all(branch) }),
        qc.invalidateQueries({ queryKey: inbox.today(branch) }),
      ]),
  });
}

export function useGaps(branch: string, allowed = true) {
  return useQuery({
    queryKey: keys.gaps(branch),
    queryFn: async () => (await api<{ gaps: Gap[] }>(`/agents/gaps${query({ branch })}`)).gaps,
    enabled: allowed && !!branch,
  });
}

/** Empty for people who may not see every chat of the branch: the suggestions come from everyone's. */
export function useLessons(branch: string, allowed = true) {
  return useQuery({
    queryKey: keys.lessons(branch),
    queryFn: async () => {
      const r = await api<{ allowed: boolean; lessons?: Lesson[] }>(`/agents/lessons${query({ branch })}`);
      return r.lessons ?? [];
    },
    enabled: allowed && !!branch,
  });
}

/** Where a question and answer come from: a customer's open question, the team's chats, or out of the blue. */
export type Teach = { question: string; answer: string } & (
  | { from: "gap" | "lesson"; id: string }
  | { from: "new" }
);

/** Makes it something the agent knows; it can use it a moment later. */
export function useTeach(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (t: Teach) => {
      const words = { question: t.question, answer: t.answer };
      const at = query({ branch });
      if (t.from === "gap") return api(`/agents/gaps/${t.id}/answer${at}`, { method: "POST", json: words });
      if (t.from === "lesson")
        return api(`/agents/lessons/${t.id}${at}`, { method: "POST", json: { action: "keep", ...words } });
      return api(`/agents/knowledge${at}`, { method: "POST", json: { kind: "qa", ...words } });
    },
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: keys.all(branch) }),
        qc.invalidateQueries({ queryKey: inbox.today(branch) }),
      ]),
  });
}

/** Leaves a question or a suggestion as it is, for good. */
export function useSkip(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ from, id }: { from: "gap" | "lesson"; id: string }) =>
      from === "gap"
        ? api(`/agents/gaps/${id}/dismiss${query({ branch })}`, { method: "POST" })
        : api(`/agents/lessons/${id}${query({ branch })}`, { method: "POST", json: { action: "skip" } }),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: keys.all(branch) }),
        qc.invalidateQueries({ queryKey: inbox.today(branch) }),
      ]),
  });
}
