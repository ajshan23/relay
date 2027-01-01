import type { Preview } from "@relay/core/inbox-types";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { keys, query } from "./inbox";

/** What /api/today gives: the parts the app shows. The website's are in apps/web/src/components/today. */

export type TodayChat = {
  id: string;
  title: string;
  channelType: string;
  channelName: string;
  preview: Preview | null;
  assignee: { id: string; name: string | null } | null;
  agentName: string | null;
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
  status: "booked" | "confirmed" | "arrived" | "no_show" | "cancelled";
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
};

export type Today = {
  timezone: string;
  counts: { waiting: number; handling: number; handled: number; mentions: number; bookings: number };
  waiting: TodayChat[];
  handling: TodayChat[];
  handled: TodayChat[];
  bookings: TodayBooking[];
  broadcasts: TodayBroadcast[];
  mira: { chats: number; handedOver: number; aiOnly: number; questions: number; bookings: number };
  canSeeReports: boolean;
};

export const todayQuery = (branch: string) => ({
  queryKey: keys.today(branch),
  queryFn: () => api<Today>(`/today${query({ branch })}`),
  enabled: !!branch,
});

export function useToday(branch: string) {
  return useQuery({
    ...todayQuery(branch),
    // The waiting times grow, also when nothing happens.
    refetchInterval: 60_000,
  });
}

type Totals = {
  conversations: number;
  aiOnly: number;
  handoffs: number;
  newContacts: number;
  bookings: number;
  closed: number;
  replyMedianSec: number | null;
};

export type Digest = {
  period: { from: string; to: string };
  previousPeriod: { from: string; to: string };
  totals: Totals;
  previous: Totals;
  reasons: { reason: string; count: number }[];
  questions: { question: string; count: number }[];
  broadcasts: { sent: number; replied: number };
};

export type Period = "yesterday" | "week";

/** How yesterday or this week went, against the same time before. */
export function useDigest(branch: string, period: Period) {
  return useQuery({
    queryKey: ["digest", branch, period],
    queryFn: () => api<Digest>(`/today/digest${query({ branch, period })}`),
    enabled: !!branch,
    staleTime: 5 * 60_000,
  });
}
