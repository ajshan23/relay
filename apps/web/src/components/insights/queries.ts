"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useBranch } from "@/components/shell/branch-context";
import { api } from "@/lib/api";

/** Shapes returned by /api/insights/* and /api/today/digest (see apps/api/src/modules/insights). */

export type Period = { from: string; to: string; timezone: string };

export type Totals = {
  conversations: number;
  messagesIn: number;
  messagesOut: number;
  aiChats: number;
  teamChats: number;
  aiOnly: number;
  handoffs: number;
  newContacts: number;
  bookings: number;
  aiBookings: number;
  closed: number;
  replyMedianSec: number | null;
  replyP90Sec: number | null;
  unanswered: number;
};

export type DayRow = {
  day: string;
  conversations: number;
  ai: number;
  team: number;
  messagesIn: number;
  opened: number;
  closed: number;
};

export type Overview = {
  period: Period;
  totals: Totals;
  previous: Totals;
  daily: DayRow[];
  hours: { dow: number; hour: number; count: number }[];
};

export type ConversationsReport = {
  period: Period;
  totals: Totals;
  previous: Totals;
  daily: DayRow[];
  replyTimes: { day: string; medianSec: number | null; p90Sec: number | null }[];
  teammates: {
    id: string;
    name: string;
    image: string | null;
    replies: number;
    chats: number;
    replyMedianSec: number | null;
  }[];
  backlog: { open: number; needsYou: number; unassigned: number; withAi: number };
};

export type AiReport = {
  chats: number;
  replies: number;
  aiOnly: number;
  handedOver: number;
  teamJoined: number;
  reasons: { reason: string; count: number }[];
  credits: { day: string; credits: number }[];
  calls: { count: number; minutes: number };
  gaps: { count: number; open: number };
  questions: { question: string; count: number }[];
  bookings: number;
};

export type AiAgentInsights = {
  period: Period;
  agents: { id: string; name: string; status: string }[];
  agentId: string | null;
  report: AiReport;
  previous: AiReport;
};

export type CampaignTotals = {
  broadcasts: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  optOuts: number;
};

export type CampaignsReport = {
  period: Period;
  broadcasts: {
    id: string;
    name: string;
    status: string;
    kind: string;
    startedAt: string | null;
    total: number;
    sent: number;
    delivered: number;
    read: number;
    replied: number;
    failed: number;
    skipped: number;
    heldBack: number;
    winner: string | null;
  }[];
  totals: CampaignTotals;
  previous: CampaignTotals;
  automations: {
    id: string;
    name: string;
    status: string;
    runs: number;
    completed: number;
    failed: number;
  }[];
};

export type BranchesReport = {
  branches: { id: string; name: string; period: { from: string; to: string }; totals: Totals }[];
};

export type Range = { from: string; to: string };

const qs = (r: Range, extra: Record<string, string | null | undefined> = {}) => {
  const s = new URLSearchParams({ from: r.from, to: r.to });
  for (const [k, v] of Object.entries(extra)) if (v) s.set(k, v);
  return s.toString();
};

export const insightsKeys = {
  all: ["insights"] as const,
  report: (name: string, branch: string, r: Range, extra?: string | null) =>
    ["insights", name, branch, r.from, r.to, extra ?? ""] as const,
};

function useReport<T>(name: string, range: Range, extra: Record<string, string | null | undefined> = {}) {
  const { branch } = useBranch();
  return useQuery({
    queryKey: insightsKeys.report(name, branch.id, range, Object.values(extra).join("|")),
    queryFn: () =>
      api<T>(`/insights/${name}?${qs(range, { branch: name === "branches" ? null : branch.id, ...extra })}`),
    enabled: !!branch.id,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export const useOverview = (r: Range) => useReport<Overview>("overview", r);
export const useConversationsReport = (r: Range) => useReport<ConversationsReport>("conversations", r);
export const useAiAgentReport = (r: Range, agent: string | null) =>
  useReport<AiAgentInsights>("ai-agent", r, { agent });
export const useCampaignsReport = (r: Range) => useReport<CampaignsReport>("campaigns", r);
export const useBranchesReport = (r: Range) => useReport<BranchesReport>("branches", r);
