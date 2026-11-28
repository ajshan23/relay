"use client";

import { useQuery } from "@tanstack/react-query";
import type { Preview } from "@/components/inbox/types";
import type { CampaignTotals, Totals } from "@/components/insights/queries";
import { useBranch } from "@/components/shell/branch-context";
import { api } from "@/lib/api";

/** Shapes returned by /api/today and /api/today/digest. */

export type TodayChat = {
  id: string;
  title: string;
  channelType: string;
  channelName: string;
  preview: Preview | null;
  assignee: { id: string; name: string | null; image: string | null } | null;
  agentName: string | null;
  state: "ai" | "needs_you" | "done" | null;
  status: "open" | "closed";
  lastAt: string | null;
  waitingSince: string | null;
  handoffReason: string | null;
  closedAt: string | null;
};

export type TodayBooking = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  status: string;
  bookedBy: "ai" | "team";
  contactName: string | null;
  conversationId: string | null;
};

export type TodayBroadcast = {
  id: string;
  name: string;
  status: string;
  total: number;
  sent: number;
  read: number;
  replied: number;
  startedAt: string | null;
  schedule: { at?: string | null } | null;
};

export type Today = {
  today: string;
  timezone: string;
  counts: { waiting: number; handling: number; handled: number; mentions: number; bookings: number };
  waiting: TodayChat[];
  handling: TodayChat[];
  handled: TodayChat[];
  bookings: TodayBooking[];
  broadcasts: TodayBroadcast[];
  mira: {
    chats: number;
    replies: number;
    handedOver: number;
    aiOnly: number;
    questions: number;
    bookings: number;
  };
  canSeeReports: boolean;
};

export type Digest = {
  period: { kind: "yesterday" | "week"; from: string; to: string; timezone: string };
  previousPeriod: { from: string; to: string };
  totals: Totals;
  previous: Totals;
  reasons: { reason: string; count: number }[];
  questions: { question: string; count: number }[];
  broadcasts: CampaignTotals;
};

/** Under the inbox's keys, so its live updates and chat changes refresh Today too. */
export const todayKeys = {
  today: (branch: string) => ["inbox", "today", branch] as const,
  digest: (branch: string, period: string) => ["inbox", "today", branch, "digest", period] as const,
};

export function useToday() {
  const { branch } = useBranch();
  return useQuery({
    queryKey: todayKeys.today(branch.id),
    queryFn: () => api<Today>(`/today?branch=${encodeURIComponent(branch.id)}`),
    enabled: !!branch.id,
    // Waiting times tick up; refresh now and then even without live events.
    refetchInterval: 60_000,
  });
}

export function useDigest(period: "yesterday" | "week", enabled = true) {
  const { branch } = useBranch();
  return useQuery({
    queryKey: todayKeys.digest(branch.id, period),
    queryFn: () => api<Digest>(`/today/digest?branch=${encodeURIComponent(branch.id)}&period=${period}`),
    enabled: !!branch.id && enabled,
    staleTime: 5 * 60_000,
  });
}
