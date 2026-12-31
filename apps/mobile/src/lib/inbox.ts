import { messagePreview } from "@relay/core/inbox";
import type {
  ConversationDetail,
  ConversationPage,
  Counts,
  InboxView,
  Message,
  MessagePage,
  MessageStatus,
} from "@relay/core/inbox-types";
import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { ApiError, api } from "./api";
import { addStandIn, type Chat, mergeNewest, moveTick, settleStandIn } from "./chat-cache";

/** Every inbox read and write. Keys start with "inbox", so live updates can refresh them (live.tsx). */

export const keys = {
  all: ["inbox"] as const,
  lists: () => ["inbox", "list"] as const,
  list: (f: ListFilter) => ["inbox", "list", f] as const,
  counts: (branch: string) => ["inbox", "counts", branch] as const,
  chat: (id: string) => ["inbox", "chat", id] as const,
  messages: (id: string) => ["inbox", "messages", id] as const,
  /** The number on the app's icon. */
  badge: () => ["inbox", "badge"] as const,
  /** Who answers in the chat right now: the AI agent or an automation. */
  handler: (id: string) => ["inbox", "handler", id] as const,
};

/** "all" is every chat, open or not: for searching. */
export type ListFilter = { branch: string; view: InboxView | "all"; q: string };

const query = (params: Record<string, string | null | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) s.set(k, v);
  const out = s.toString();
  return out ? `?${out}` : "";
};

export function useChats(filter: ListFilter) {
  return useInfiniteQuery({
    queryKey: keys.list(filter),
    queryFn: ({ pageParam }) =>
      api<ConversationPage>(`/conversations${query({ ...filter, cursor: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !!filter.branch,
  });
}

/** How many chats the branch has in each view, and how many are unread. */
export function useCounts(branch: string) {
  return useQuery({
    queryKey: keys.counts(branch),
    queryFn: () => api<Counts>(`/conversations/counts${query({ branch })}`),
    enabled: !!branch,
  });
}

export function useChat(id: string) {
  return useQuery({
    queryKey: keys.chat(id),
    queryFn: () => api<ConversationDetail>(`/conversations/${id}`),
  });
}

export function useMessages(id: string) {
  return useInfiniteQuery({
    queryKey: keys.messages(id),
    queryFn: ({ pageParam }) =>
      api<MessagePage>(`/conversations/${id}/messages${query({ before: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
}

const refreshing = new Set<string>();
const again = new Map<string, string[]>();

/**
 * Brings an open chat up to date with one request, however far back it was scrolled. `changed`: messages known
 * to have changed. Does nothing for a chat that isn't kept on this phone.
 */
export async function refreshNewest(qc: QueryClient, id: string, changed: string[] = []): Promise<void> {
  const key = keys.messages(id);
  if (!qc.getQueryData<Chat>(key)) return;
  if (refreshing.has(id)) {
    again.set(id, [...(again.get(id) ?? []), ...changed]);
    return;
  }
  refreshing.add(id);
  try {
    const fresh = await api<MessagePage>(`/conversations/${id}/messages`);
    const chat = qc.getQueryData<Chat>(key);
    const merged = chat && mergeNewest(chat, fresh, changed);
    if (merged) qc.setQueryData(key, merged);
    else await qc.invalidateQueries({ queryKey: key });
  } catch {
    await qc.invalidateQueries({ queryKey: key });
  } finally {
    refreshing.delete(id);
    const next = again.get(id);
    if (next) {
      again.delete(id);
      void refreshNewest(qc, id, next);
    }
  }
}

/** Moves a message's ticks on screen without a request. False when the chat has to be fetched after all. */
export function applyTick(
  qc: QueryClient,
  id: string,
  messageId: string,
  tick: { status: MessageStatus; deliveredAt: string | null; readAt: string | null },
): boolean {
  const key = keys.messages(id);
  const chat = qc.getQueryData<Chat>(key);
  if (!chat) return true; // Not kept here: nothing to show.
  const moved = moveTick(chat, messageId, tick);
  if (!moved) return false;
  if (moved !== chat) qc.setQueryData(key, moved);
  // A fetch under way may answer from before this tick, and would put the old one back.
  return !refreshing.has(id) && !qc.isFetching({ queryKey: key });
}

/** Changes one chat's row in every list on this phone; `toTop` also moves it to the first place. */
function changeRow(
  qc: QueryClient,
  id: string,
  change: (row: ConversationPage["conversations"][number]) => ConversationPage["conversations"][number],
  toTop = false,
) {
  qc.setQueriesData<InfiniteData<ConversationPage>>({ queryKey: keys.lists() }, (data) => {
    const row = data?.pages.flatMap((p) => p.conversations).find((c) => c.id === id);
    if (!data || !row) return data;
    const changed = change(row);
    return {
      ...data,
      pages: data.pages.map((p, i) => ({
        ...p,
        conversations: toTop
          ? [...(i === 0 ? [changed] : []), ...p.conversations.filter((c) => c.id !== id)]
          : p.conversations.map((c) => (c === row ? changed : c)),
      })),
    };
  });
}

/** Everything in the chat is seen. Answers when they last looked before. */
export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ previousReadAt: string | null }>(`/conversations/${id}/read`, { method: "POST" }),
    // The badge goes at once; the server confirms with a live update.
    onMutate: (id) => changeRow(qc, id, (row) => ({ ...row, unreadCount: 0 })),
  });
}

/** Sends a reply. It shows at once with a clock, and goes away again if the server doesn't take it. */
export function useSend(id: string, options: { email: boolean; myName: string }) {
  const qc = useQueryClient();
  const key = keys.messages(id);
  return useMutation({
    mutationFn: (text: string) =>
      api<{ message: { id: string } }>(`/conversations/${id}/${options.email ? "emails" : "messages"}`, {
        method: "POST",
        json: { text },
      }),
    onMutate: async (text) => {
      await qc.cancelQueries({ queryKey: key });
      const type = options.email ? "email" : "text";
      const standIn: Message = {
        id: `pending-${Date.now()}`,
        direction: "outbound",
        senderType: "user",
        sender: { kind: "user", id: null, name: options.myName },
        type,
        content: { type, text },
        status: "queued",
        error: null,
        sentAt: new Date().toISOString(),
        deliveredAt: null,
        readAt: null,
        attachments: [],
        reactions: [],
        replyTo: null,
        receipts: null,
        pending: true,
      };
      qc.setQueryData<Chat>(key, (chat) => chat && addStandIn(chat, standIn));
      const preview = messagePreview(type, standIn.content, "outbound", options.myName);
      changeRow(qc, id, (row) => ({ ...row, preview, activityAt: standIn.sentAt }), true);
      return { standInId: standIn.id };
    },
    onSuccess: (res, _text, sent) => {
      qc.setQueryData<Chat>(key, (chat) => chat && settleStandIn(chat, sent.standInId, res.message.id));
    },
    onError: (_err, _text, sent) => {
      if (sent) qc.setQueryData<Chat>(key, (chat) => chat && settleStandIn(chat, sent.standInId, null));
    },
    onSettled: () => {
      void refreshNewest(qc, id);
      void qc.invalidateQueries({ queryKey: keys.lists() });
      // A person answered: the AI agent or automation steps aside.
      void qc.invalidateQueries({ queryKey: keys.handler(id) });
    },
  });
}

/** Sends a failed message again. `confirm`: it may have arrived the first time, and they said yes anyway. */
export function useRetry(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ messageId, confirm }: { messageId: string; confirm: boolean }) =>
      api(`/conversations/${id}/messages/${messageId}/retry`, { method: "POST", json: { confirm } }),
    onSettled: () => refreshNewest(qc, id),
  });
}

export type Handler = {
  current: { kind: "automation" | "ai"; name: string; status: string; test: boolean } | null;
  /** They may stop it. */
  canRun: boolean;
};

/** Who answers in this chat right now, if it isn't the team. */
export function useHandler(id: string, branch: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.handler(id),
    queryFn: () => api<Handler>(`/automations/chat/${id}${query({ branch })}`),
    enabled: enabled && !!branch,
    // Someone whose role can't see automations simply gets no bar.
    retry: (count, err) => count < 1 && !(err instanceof ApiError),
  });
}

/** Takes the chat over from the AI agent, or stops the automation in it. */
export function useTakeOver(id: string, branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api(`/automations/chat/${id}/stop${query({ branch })}`, { method: "POST" }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}

/** A real word: 3+ letters or digits in a row (any script), or two words. */
const hasWord = (text: string) => /[\p{L}\p{N}]{3,}/u.test(text) || /\S\s+\S/.test(text.trim());
/** WhatsApp shows "typing…" for up to 25 s; while someone keeps typing, renew it this often. */
const TYPING_RENEW_MS = 20_000;

/** Call with the reply on every change: the customer sees "typing…" once there's a real word. */
export function useTypingSignal(id: string) {
  const sentAt = useRef(0);
  return (text: string) => {
    if (!text.trim()) {
      // Sent or emptied: the next reply signals afresh.
      sentAt.current = 0;
      return;
    }
    if (!hasWord(text) || Date.now() - sentAt.current < TYPING_RENEW_MS) return;
    sentAt.current = Date.now();
    void api(`/conversations/${id}/typing`, { method: "POST" }).catch(() => undefined);
  };
}
