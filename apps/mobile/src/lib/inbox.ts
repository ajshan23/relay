import { messagePreview } from "@relay/core/inbox";
import type {
  ConversationDetail,
  ConversationPage,
  Counts,
  InboxView,
  Message,
  MessagePage,
  MessageStatus,
  Person,
  Upload,
} from "@relay/core/inbox-types";
import type { Pin } from "@relay/core/places";
import { templateMessageContent } from "@relay/core/templates";
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { ApiError, api } from "./api";
import { addStandIn, type Chat, mergeNewest, moveTick, setReaction, settleStandIn } from "./chat-cache";
import type { Template } from "./templates";

/** Every inbox read and write. Keys start with "inbox", so live updates can refresh them (live.tsx). */

export const keys = {
  all: ["inbox"] as const,
  lists: () => ["inbox", "list"] as const,
  list: (f: ListFilter) => ["inbox", "list", f] as const,
  counts: (branch: string) => ["inbox", "counts", branch] as const,
  /** The first screen: who waits, who Mira answers, what is done. */
  today: (branch: string) => ["inbox", "today", branch] as const,
  chat: (id: string) => ["inbox", "chat", id] as const,
  messages: (id: string) => ["inbox", "messages", id] as const,
  /** The number on the app's icon. */
  badge: () => ["inbox", "badge"] as const,
  /** Who answers in the chat right now: the AI agent or an automation. */
  handler: (id: string) => ["inbox", "handler", id] as const,
  media: (of: string, show: string) => ["inbox", "media", of, show] as const,
  callLog: (branch: string, show: string) => ["inbox", "calls", branch, show] as const,
  call: (id: string) => ["inbox", "call", id] as const,
  /** What goes out later in the chat. */
  planned: (id: string) => ["inbox", "planned", id] as const,
};

/** "all" is every chat, open or not: for searching. */
export type ListFilter = { branch: string; view: InboxView | "all"; q: string };

export const query = (params: Record<string, string | null | undefined>) => {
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

export const chatQuery = (id: string) =>
  queryOptions({
    queryKey: keys.chat(id),
    queryFn: () => api<ConversationDetail>(`/conversations/${id}`),
  });
export const useChat = (id: string) => useQuery(chatQuery(id));

export const messagesQuery = (id: string) =>
  infiniteQueryOptions({
    queryKey: keys.messages(id),
    queryFn: ({ pageParam }) =>
      api<MessagePage>(`/conversations/${id}/messages${query({ before: pageParam })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
export const useMessages = (id: string) => useInfiniteQuery(messagesQuery(id));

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

export type Outgoing = {
  text: string;
  /** Sent to Relay before (files.ts). An email takes several, a chat message one. */
  uploads: Upload[];
  /** The message this one answers. */
  replyTo?: Message | null;
  /** A ready template with its details filled in, instead of words of your own. */
  template?: { template: Template; values: Record<string, string> };
  /** A place on the map, instead of words. */
  pin?: Pin;
};

/** Sends a reply. It shows at once with a clock, and goes away again if the server doesn't take it. */
export function useSend(id: string, options: { email: boolean; myName: string }) {
  const qc = useQueryClient();
  const key = keys.messages(id);
  return useMutation({
    mutationFn: ({ text, uploads, replyTo, template, pin }: Outgoing) =>
      options.email
        ? api<{ message: { id: string } }>(`/conversations/${id}/emails`, {
            method: "POST",
            json: {
              text: text || undefined,
              uploadIds: uploads.length ? uploads.map((u) => u.id) : undefined,
            },
          })
        : api<{ message: { id: string } }>(`/conversations/${id}/messages`, {
            method: "POST",
            json: {
              text: text || undefined,
              uploadId: uploads[0]?.id,
              voice: uploads[0]?.voice || undefined,
              replyToMessageId: replyTo?.id,
              templateId: template?.template.id,
              values: template?.values,
              location: pin,
            },
          }),
    onMutate: async ({ text, uploads, replyTo, template, pin }) => {
      await qc.cancelQueries({ queryKey: key });
      const type = options.email
        ? "email"
        : template
          ? "template"
          : pin
            ? "location"
            : (uploads[0]?.kind ?? "text");
      const standIn: Message = {
        id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        direction: "outbound",
        senderType: "user",
        sender: { kind: "user", id: null, name: options.myName },
        type,
        content: template
          ? templateMessageContent(template.template, template.values)
          : pin
            ? { type, ...pin }
            : type === "text" || type === "email"
              ? { type, text }
              : {
                  type,
                  caption: text || null,
                  ...(uploads[0]?.voice ? { voice: true, transcriptSeconds: uploads[0].seconds } : {}),
                },
        status: "queued",
        error: null,
        sentAt: new Date().toISOString(),
        deliveredAt: null,
        readAt: null,
        attachments: uploads.map((u) => ({ ...u, status: "stored" as const })),
        reactions: [],
        replyTo: replyTo
          ? {
              ...messagePreview(replyTo.type, replyTo.content, replyTo.direction, replyTo.sender.name),
              id: replyTo.id,
            }
          : null,
        receipts: null,
        pending: true,
      };
      qc.setQueryData<Chat>(key, (chat) => chat && addStandIn(chat, standIn));
      const preview = messagePreview(type, standIn.content, "outbound", options.myName);
      changeRow(qc, id, (row) => ({ ...row, preview, activityAt: standIn.sentAt }), true);
      return { standInId: standIn.id };
    },
    onSuccess: (res, _sent, was) => {
      qc.setQueryData<Chat>(key, (chat) => chat && settleStandIn(chat, was.standInId, res.message.id));
    },
    onError: (_err, _sent, was) => {
      if (was) qc.setQueryData<Chat>(key, (chat) => chat && settleStandIn(chat, was.standInId, null));
    },
    onSettled: () => {
      void refreshNewest(qc, id);
      void qc.invalidateQueries({ queryKey: keys.lists() });
      // A person answered: the AI agent or automation steps aside.
      void qc.invalidateQueries({ queryKey: keys.handler(id) });
    },
  });
}

/** Reacts to a message, or takes the reaction away with "". The business has one per message. */
export function useReact(id: string) {
  const qc = useQueryClient();
  const key = keys.messages(id);
  return useMutation({
    mutationFn: ({ messageId, emoji }: { messageId: string; emoji: string }) =>
      api(`/conversations/${id}/messages/${messageId}/react`, { method: "POST", json: { emoji } }),
    onMutate: async ({ messageId, emoji }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<Chat>(key);
      qc.setQueryData<Chat>(key, (chat) => chat && setReaction(chat, messageId, emoji));
      return { before };
    },
    onError: (_err, _sent, was) => qc.setQueryData(key, was?.before),
    onSettled: (_r, _err, { messageId }) => refreshNewest(qc, id, [messageId]),
  });
}

export type Draft = {
  text: string;
  agentName: string;
  /** Said when the AI agent would rather a person answered. */
  note: string | null;
};

/** The AI agent writes the next reply, for a person to check and send. Uses one AI credit. */
export const useDraft = (id: string) =>
  useMutation({
    mutationFn: async () =>
      (await api<{ draft: Draft }>(`/conversations/${id}/draft`, { method: "POST" })).draft,
  });

export type Match = { id: string; sentAt: string; snippet: string };

/** Messages in this chat with these words, newest first, from its whole history (50 at most). */
export function useFind(id: string, q: string) {
  return useQuery({
    queryKey: ["inbox", "find", id, q],
    queryFn: async () =>
      (await api<{ matches: Match[] }>(`/conversations/${id}/messages/search${query({ q })}`)).matches,
    enabled: q.length >= 2,
    staleTime: 10_000,
  });
}

/** Adds a note only the team sees. A mention is written "@[Name](their id)". */
export function useAddNote(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (text: string) => api(`/conversations/${id}/notes`, { method: "POST", json: { text } }),
    onSettled: () => refreshNewest(qc, id),
  });
}

/** Teammates who can take this chat. */
export function useAssignees(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["inbox", "assignees", id],
    queryFn: async () => (await api<{ users: Person[] }>(`/conversations/${id}/assignees`)).users,
    enabled,
    staleTime: 60_000,
  });
}

/** Gives the chat to someone, closes or reopens it, or puts it away until later. */
export function useChangeChat(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (change: {
      assignedUserId?: string | null;
      status?: "open" | "closed";
      snoozedUntil?: string | null;
    }) => api(`/conversations/${id}`, { method: "PATCH", json: change }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.all }),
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
