"use client";

import type { AgentToolSave, HttpToolConfig, McpServerTool, McpToolConfig } from "@relay/core/agent-tools";
import type { AgentSettings } from "@relay/core/agents";
import type { BookingRange } from "@relay/core/bookings";
import type { LessonFlag } from "@relay/core/chat-lessons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { mediaUrl } from "@/components/catalog/media-url";
import { inBranch } from "@/components/contacts/queries";
import { useBranch } from "@/components/shell/branch-context";
import { api } from "@/lib/api";
import type { AskAgent } from "./test-chat";

/** The branch's AI agent ("Mira"): settings, what it knows, trying it out, and what it costs. */

/** testing: on the real number, answering only its testers. */
export type AgentStatus = "draft" | "live" | "paused" | "testing";

export type Agent = AgentSettings & {
  id: string;
  branchId: string;
  status: AgentStatus;
  triedAt: string | null;
  updatedAt: string;
};

export type Credits = { used: number; allowance: number; left: number };

export type AgentsOverview = {
  agents: Agent[];
  knowledge: { ready: number; all: number };
  credits: Credits;
  /** When the business is open (Booking settings). */
  opening: { hours: BookingRange[]; closedDates: string[]; timezone: string };
  aiReady: boolean;
  /** A voice service is set up on the server, so replies can be voice notes. */
  voiceReady: boolean;
  canManage: boolean;
  starters: { id: string; label: string; role: string; instructions: string }[];
};

export type KnowledgeKind = "text" | "qa" | "file" | "website";
export type KnowledgeSource = {
  id: string;
  kind: KnowledgeKind;
  title: string;
  body: string | null;
  qa: { question: string; answer: string } | null;
  url: string | null;
  fileName: string | null;
  status: "queued" | "indexing" | "ready" | "failed";
  error: string | null;
  chunkCount: number;
  updatedAt: string;
  indexedAt: string | null;
};

export type Gap = { id: string; question: string; conversationId: string | null; createdAt: string };

export type TryOutcome =
  | { kind: "reply"; text: string; gap?: string }
  | { kind: "options"; text: string; options: { id: string; title: string }[] }
  | { kind: "handoff"; reason: string; summary: string; text?: string }
  | { kind: "close"; reason: string; text?: string }
  | { kind: "items"; itemIds: string[]; text?: string; action: "order" | "book" | "none" }
  | { kind: "media"; itemId: string; text?: string }
  | { kind: "confirm"; toolName: string; toolId: string; mcpTool?: string; input: unknown; text: string }
  | { kind: "silent" };

/** What a change in Try would have called (nothing is sent from Try). */
export type WouldSend =
  | { kind: "http"; method: string; url: string; headers: Record<string, string>; body: unknown }
  | { kind: "http"; error: string }
  | { kind: "mcp"; tool?: string; input: unknown }
  | { kind: "booking"; text: string };

/** An item as Mira shows it (from the catalogue). */
export type TryCard = {
  id: string;
  title: string;
  description: string;
  priceText: string | null;
  details: string[];
  primaryMediaId: string | null;
  /** Where its small photo is, set by whoever shows the card. */
  photo?: string | null;
  mediaCount: number;
  variants: { id: string; title: string; available: boolean }[];
};

export type TryResult = {
  outcome: TryOutcome;
  wouldSend: WouldSend | null;
  cards: TryCard[];
  tools: { name: string; input: unknown; ok: boolean }[];
  knowledge: { source: string; text: string }[];
  usage: {
    model: string;
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    costMicros: number;
    latencyMs: number;
  }[];
};

export const agentKeys = {
  overview: (branch: string) => ["agents", branch] as const,
  knowledge: (branch: string) => ["agents", branch, "knowledge"] as const,
  gaps: (branch: string) => ["agents", branch, "gaps"] as const,
  lessons: (branch: string) => ["agents", branch, "lessons"] as const,
  usage: (branch: string) => ["agents", branch, "usage"] as const,
  tools: (branch: string, agentId: string) => ["agents", branch, "tools", agentId] as const,
};

const useBranchId = () => useBranch().branch.id;

export function useAgents() {
  const branch = useBranchId();
  return useQuery({
    queryKey: agentKeys.overview(branch),
    queryFn: () => api<AgentsOverview>(inBranch("/agents", branch)),
    enabled: !!branch,
  });
}

export function useAgentActions() {
  const branch = useBranchId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: agentKeys.overview(branch) });
  return {
    create: useMutation({
      mutationFn: (body: { starter?: string; name?: string }) =>
        api<{ agent: Agent }>(inBranch("/agents", branch), { method: "POST", json: body }),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: ({ id, ...body }: Partial<AgentSettings> & { id: string }) =>
        api<{ agent: Agent }>(inBranch(`/agents/${id}`, branch), { method: "PATCH", json: body }),
      onSuccess: refresh,
    }),
    setStatus: useMutation({
      mutationFn: ({
        id,
        ...json
      }: {
        id: string;
        status: Exclude<AgentStatus, "testing">;
        answerUnclaimed?: boolean;
        afterHours?: boolean;
      }) => api<{ agent: Agent }>(inBranch(`/agents/${id}/status`, branch), { method: "POST", json }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api<{ ok: true }>(inBranch(`/agents/${id}`, branch), { method: "DELETE" }),
      onSuccess: refresh,
    }),
  };
}

/** Asks the agent as someone from the business: one real turn, nothing sent. */
export function useAskAgent(agentId: string): AskAgent {
  const branch = useBranchId();
  const qc = useQueryClient();
  return async (messages) => {
    const r = await api<TryResult>(inBranch(`/agents/${agentId}/try`, branch), {
      method: "POST",
      json: { messages },
    });
    void qc.invalidateQueries({ queryKey: agentKeys.overview(branch) });
    return {
      ...r,
      cards: r.cards.map((c) => ({
        ...c,
        photo: c.primaryMediaId ? mediaUrl(branch, c.primaryMediaId, true) : null,
      })),
    };
  };
}

export type AgentTesting = {
  status: AgentStatus;
  code: string | null;
  expiresAt: string | null;
  numbers: { id: string; name: string; phone: string | null; onPhone: boolean; link: string | null }[];
  testers: {
    contactId: string;
    conversationId: string | null;
    name: string | null;
    since: string;
    answers: number;
  }[];
  /** Live automations on these numbers that start on a message: they answer before she does. */
  automations: { id: string; name: string }[];
};

/** Testing on the real number: starting it, the code to scan and who's testing. */
export function useAgentTesting(agentId: string, enabled: boolean) {
  const branch = useBranchId();
  const qc = useQueryClient();
  const queryKey = ["agents", branch, "testing", agentId] as const;
  const path = inBranch(`/agents/${agentId}/testing`, branch);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: agentKeys.overview(branch) });
    void qc.invalidateQueries({ queryKey: ["start", branch] });
  };
  return {
    // Opening the dialog starts the test, or gives a new code when the last one ran out.
    start: useMutation({
      mutationFn: () => api<AgentTesting>(path, { method: "POST" }),
      onSuccess: (r) => {
        qc.setQueryData(queryKey, r);
        refresh();
      },
    }),
    state: useQuery({
      queryKey,
      queryFn: () => api<AgentTesting>(path),
      enabled,
      // People watch this while they scan and write.
      refetchInterval: enabled ? 2_000 : false,
    }),
    stop: useMutation({
      mutationFn: () => api(path, { method: "DELETE" }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (contactId: string) =>
        api<AgentTesting>(inBranch(`/agents/${agentId}/testing/testers/${contactId}`, branch), {
          method: "DELETE",
        }),
      onSuccess: (r) => qc.setQueryData(queryKey, r),
    }),
  };
}

export type TryLink = { secret: string; expiresAt: string; openedAt: string | null; turns: number };

/** The link that lets anyone who has it chat with the agent on their phone. */
export function useTryLink(agentId: string, enabled: boolean) {
  const branch = useBranchId();
  const qc = useQueryClient();
  const queryKey = ["agents", branch, "link", agentId] as const;
  const path = inBranch(`/agents/${agentId}/link`, branch);
  const set = (r: { link: TryLink | null }) => qc.setQueryData(queryKey, r);
  return {
    // Opening the dialog makes the link when there's none, so the code is there straight away.
    link: useQuery({
      queryKey,
      queryFn: () => api<{ link: TryLink | null }>(path, { method: "POST", json: {} }),
      enabled,
      staleTime: 0,
      refetchOnWindowFocus: false,
    }),
    renew: useMutation({
      mutationFn: () => api<{ link: TryLink }>(path, { method: "POST", json: { renew: true } }),
      onSuccess: set,
    }),
    off: useMutation({
      mutationFn: () => api<{ link: null }>(path, { method: "DELETE" }),
      onSuccess: set,
    }),
  };
}

export function useKnowledge() {
  const branch = useBranchId();
  return useQuery({
    queryKey: agentKeys.knowledge(branch),
    queryFn: () =>
      api<{ sources: KnowledgeSource[] }>(inBranch("/agents/knowledge", branch)).then((r) => r.sources),
    enabled: !!branch,
    // While something is being read, check back every few seconds.
    refetchInterval: (q) =>
      q.state.data?.some((s) => s.status === "queued" || s.status === "indexing") ? 2500 : false,
  });
}

export type NewKnowledge =
  | { kind: "text"; title: string; body: string }
  | { kind: "qa"; question: string; answer: string }
  | { kind: "website"; url: string };

export function useKnowledgeActions() {
  const branch = useBranchId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["agents", branch] });
  return {
    add: useMutation({
      mutationFn: (body: NewKnowledge) =>
        api<{ source: KnowledgeSource }>(inBranch("/agents/knowledge", branch), {
          method: "POST",
          json: body,
        }),
      onSuccess: refresh,
    }),
    upload: useMutation({
      mutationFn: (file: File) => {
        const form = new FormData();
        form.append("file", file);
        return api(inBranch("/agents/knowledge/file", branch), { method: "POST", body: form });
      },
      onSuccess: refresh,
    }),
    edit: useMutation({
      mutationFn: ({
        id,
        ...body
      }: {
        id: string;
        title?: string;
        body?: string;
        question?: string;
        answer?: string;
      }) => api(inBranch(`/agents/knowledge/${id}`, branch), { method: "PATCH", json: body }),
      onSuccess: refresh,
    }),
    reindex: useMutation({
      mutationFn: (id: string) =>
        api(inBranch(`/agents/knowledge/${id}/reindex`, branch), { method: "POST" }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api(inBranch(`/agents/knowledge/${id}`, branch), { method: "DELETE" }),
      onSuccess: refresh,
    }),
  };
}

export function useGaps() {
  const branch = useBranchId();
  return useQuery({
    queryKey: agentKeys.gaps(branch),
    queryFn: () => api<{ gaps: Gap[] }>(inBranch("/agents/gaps", branch)).then((r) => r.gaps),
    enabled: !!branch,
  });
}

export function useGapActions() {
  const branch = useBranchId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["agents", branch] });
  return {
    answer: useMutation({
      mutationFn: ({ id, question, answer }: { id: string; question: string; answer: string }) =>
        api(inBranch(`/agents/gaps/${id}/answer`, branch), { method: "POST", json: { question, answer } }),
      onSuccess: refresh,
    }),
    dismiss: useMutation({
      mutationFn: (id: string) => api(inBranch(`/agents/gaps/${id}/dismiss`, branch), { method: "POST" }),
      onSuccess: refresh,
    }),
  };
}

/** An answer the team often gives, found in the branch's own chats. */
export type Lesson = {
  id: string;
  question: string;
  answer: string;
  chats: number;
  flags: LessonFlag[];
  /** What the agent says today, when that's something else. */
  agentAnswer: string | null;
};

export type Lessons =
  | { allowed: false }
  | {
      allowed: true;
      /** Chats there are to learn from. */
      chats: number;
      enough: boolean;
      /** How far the old chats have been copied from the phone (0-100), while that's going on. */
      importing: number | null;
      run: {
        id: string;
        status: "queued" | "reading" | "thinking" | "ready" | "failed";
        chats: number;
        questions: number;
        error: string | null;
        finishedAt: string | null;
      } | null;
      lessons: Lesson[];
      known: { id: string; question: string; chats: number }[];
    };

export const readingChats = (data: Lessons | undefined) =>
  !!data?.allowed && !!data.run && ["queued", "reading", "thinking"].includes(data.run.status);

export function useLessons() {
  const branch = useBranchId();
  return useQuery({
    queryKey: agentKeys.lessons(branch),
    queryFn: () => api<Lessons>(inBranch("/agents/lessons", branch)),
    enabled: !!branch,
    refetchInterval: (q) =>
      readingChats(q.state.data)
        ? 1_500
        : q.state.data?.allowed && q.state.data.importing !== null
          ? 30_000
          : false,
  });
}

export function useLessonActions() {
  const branch = useBranchId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["agents", branch] });
  const send = (path: string, json?: unknown) =>
    api(inBranch(`/agents/lessons${path}`, branch), { method: "POST", json });
  return {
    start: useMutation({
      mutationFn: (agentId: string) => send("", { agentId, agreed: true }),
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: ["start", branch] });
        return refresh();
      },
    }),
    stop: useMutation({ mutationFn: () => send("/stop"), onSuccess: refresh }),
    decide: useMutation({
      mutationFn: ({
        id,
        ...decision
      }: { id: string } & (
        | { action: "keep"; question: string; answer: string }
        | { action: "skip" | "undo" }
      )) => send(`/${id}`, decision),
      onSuccess: refresh,
    }),
  };
}

export function useAgentUsage() {
  const branch = useBranchId();
  return useQuery({
    queryKey: agentKeys.usage(branch),
    queryFn: () =>
      api<{ credits: Credits; month: { costUsd: number; replies: number; tries: number } }>(
        inBranch("/agents/usage", branch),
      ),
    enabled: !!branch,
  });
}

// ------------------------------------------------------------------ the agent's own tools

export type AgentToolRow = {
  id: string;
  kind: "http" | "mcp";
  name: string;
  title: string;
  description: string;
  enabled: boolean;
  confirm: boolean;
  config: HttpToolConfig | McpToolConfig;
  hasSecret: boolean;
  secretHint: string | null;
  lastTestOk: boolean | null;
  lastTestedAt: string | null;
  updatedAt: string;
};

export type ToolCallRow = {
  id: string;
  toolId: string | null;
  title: string | null;
  name: string;
  mode: "live" | "test";
  status: "ok" | "error" | "declined" | "not_sent";
  httpStatus: number | null;
  ms: number | null;
  error: string | null;
  conversationId: string | null;
  createdAt: string;
};

export type ToolsOverview = {
  tools: AgentToolRow[];
  calls: ToolCallRow[];
  limits: { perAgent: number; mcpAllowed: number };
  /** The server can keep keys safe (CHANNEL_SECRET_KEY is set). */
  ready: boolean;
  canManage: boolean;
};

export type ToolTestResult =
  | {
      ok: true;
      status: number;
      ms: number;
      answer: unknown;
      paths: string[];
      agentSees: unknown;
      request: { method: string; url: string; headers: Record<string, string>; body: unknown };
    }
  | {
      ok: false;
      error: string;
      status?: number | null;
      ms?: number | null;
      request?: { method: string; url: string; headers: Record<string, string>; body: unknown };
    };

export type SecretInput = { header: string; value: string } | null | undefined;

export function useTools(agentId: string) {
  const branch = useBranchId();
  return useQuery({
    queryKey: agentKeys.tools(branch, agentId),
    queryFn: () => api<ToolsOverview>(inBranch(`/agents/${agentId}/tools`, branch)),
    enabled: !!branch,
  });
}

export function useToolActions(agentId: string) {
  const branch = useBranchId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: agentKeys.tools(branch, agentId) });
  const base = `/agents/${agentId}/tools`;
  return {
    save: useMutation({
      mutationFn: ({ id, ...body }: AgentToolSave & { id?: string }) =>
        api<{ tool: AgentToolRow }>(inBranch(id ? `${base}/${id}` : base, branch), {
          method: id ? "PUT" : "POST",
          json: body,
        }),
      onSuccess: refresh,
    }),
    setEnabled: useMutation({
      mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
        api(inBranch(`${base}/${id}/enabled`, branch), { method: "POST", json: { enabled } }),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (id: string) => api(inBranch(`${base}/${id}`, branch), { method: "DELETE" }),
      onSuccess: refresh,
    }),
    test: useMutation({
      mutationFn: (body: {
        config: HttpToolConfig;
        values: Record<string, string | number | boolean>;
        secret?: SecretInput;
        toolId?: string;
      }) => api<ToolTestResult>(inBranch(`${base}/test`, branch), { method: "POST", json: body }),
      onSuccess: refresh,
    }),
    listMcp: useMutation({
      mutationFn: (body: { url: string; secret?: SecretInput; toolId?: string }) =>
        api<{ ok: true; tools: McpServerTool[]; listedAt: string } | { ok: false; error: string }>(
          inBranch(`${base}/mcp`, branch),
          { method: "POST", json: body },
        ),
    }),
  };
}

// ------------------------------------------------------------------ Google Tasks (follow-ups)

export type TaskConnection = {
  accountEmail: string | null;
  listId: string | null;
  listName: string | null;
  lists: { id: string; name: string }[];
  enabled: boolean;
  onHandoff: boolean;
  status: "active" | "needs_reconnect";
  lastError: string | null;
  updatedAt: string;
};

export type FollowUpRow = {
  id: string;
  title: string;
  dueDate: string | null;
  status: "sending" | "open" | "done" | "failed";
  source: "agent" | "handoff";
  conversationId: string | null;
  error: string | null;
  createdAt: string;
};

type TasksView = {
  configured: boolean;
  connection: TaskConnection | null;
  recent: FollowUpRow[];
  canManage: boolean;
};

const tasksKey = (branch: string) => ["agents", branch, "google-tasks"] as const;

export function useGoogleTasks() {
  const { branch } = useBranch();
  return useQuery({
    queryKey: tasksKey(branch.id),
    queryFn: () => api<TasksView>(inBranch("/agents/google-tasks", branch.id)),
  });
}

export function useGoogleTasksActions() {
  const { branch } = useBranch();
  const qc = useQueryClient();
  const set = (v: TasksView) => qc.setQueryData(tasksKey(branch.id), v);
  return {
    connect: useMutation({
      mutationFn: () =>
        api<{ url: string }>(inBranch("/agents/google-tasks/connect", branch.id), { method: "POST" }),
      onSuccess: ({ url }) => {
        window.location.assign(url);
      },
    }),
    update: useMutation({
      mutationFn: (json: { listId?: string; newList?: true; enabled?: boolean; onHandoff?: boolean }) =>
        api<TasksView>(inBranch("/agents/google-tasks", branch.id), { method: "PUT", json }),
      onSuccess: set,
    }),
    reload: useMutation({
      mutationFn: () => api<TasksView>(inBranch("/agents/google-tasks/lists", branch.id), { method: "POST" }),
      onSuccess: set,
    }),
    disconnect: useMutation({
      mutationFn: () => api(inBranch("/agents/google-tasks", branch.id), { method: "DELETE" }),
      onSuccess: () => qc.invalidateQueries({ queryKey: tasksKey(branch.id) }),
    }),
  };
}
