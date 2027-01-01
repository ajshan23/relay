import type { Message, MessagePage, MessageStatus } from "@relay/core/inbox-types";

/*
 * Changes to a chat that's already on screen, without loading all of it again. The same rules as the web's
 * components/inbox/queries.ts, as plain functions. A chat is kept as pages, newest page first; inside a page
 * the oldest message comes first.
 */

export type Chat = { pages: MessagePage[]; pageParams: unknown[] };

/** The history endpoint's page size. */
const HISTORY_PAGE = 50;

const order = (a: Message, b: Message) =>
  a.sentAt < b.sentAt ? -1 : a.sentAt > b.sentAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Puts the newest page, just fetched, into what's on screen: new messages added, changed ones replaced, older
 * ones left alone. Null when that can't be done and the chat has to be loaded again: more than a page came at
 * once, or a message in `changed` isn't among the newest.
 */
export function mergeNewest(chat: Chat, fresh: MessagePage, changed: string[] = []): Chat | null {
  const first = chat.pages[0];
  if (!first) return { ...chat, pages: [fresh] };
  const freshIds = new Set(fresh.messages.map((m) => m.id));
  const known = first.messages.filter((m) => !m.pending);
  if (fresh.messages.length >= HISTORY_PAGE && known.length && !known.some((m) => freshIds.has(m.id)))
    return null;
  const older = chat.pages.slice(1).flatMap((p) => p.messages);
  if (changed.some((id) => !freshIds.has(id) && older.some((m) => m.id === id))) return null;
  // The newest page is the truth for its own time span: what it no longer has (a deleted note) goes. Older
  // messages stay, and so do stand-ins that are still being sent.
  const oldest = fresh.messages[0];
  const keep = (m: Message) =>
    !freshIds.has(m.id) && (!!m.pending || (fresh.nextBefore !== null && !!oldest && order(m, oldest) < 0));
  return {
    ...chat,
    pages: [
      { ...first, messages: [...first.messages.filter(keep), ...fresh.messages].sort(order) },
      ...chat.pages.slice(1).map((p) => ({ ...p, messages: p.messages.filter((m) => !freshIds.has(m.id)) })),
    ],
  };
}

const ticks = ["queued", "sending", "accepted", "sent", "delivered", "read", "played"];

/**
 * Moves one message's ticks forward. Null when the chat has to be fetched after all: the message isn't among
 * those loaded, or it had failed.
 */
export function moveTick(
  chat: Chat,
  messageId: string,
  tick: { status: MessageStatus; deliveredAt: string | null; readAt: string | null },
): Chat | null {
  const now = chat.pages.flatMap((p) => p.messages).find((m) => m.id === messageId);
  if (!now || now.status === "failed") return null;
  if (ticks.indexOf(tick.status) <= ticks.indexOf(now.status)) return chat;
  return {
    ...chat,
    pages: chat.pages.map((p) =>
      p.messages.includes(now)
        ? { ...p, messages: p.messages.map((m) => (m === now ? { ...m, ...tick } : m)) }
        : p,
    ),
  };
}

/** Shows a reply at once, before the server has it. */
export function addStandIn(chat: Chat, message: Message): Chat {
  const [first, ...rest] = chat.pages;
  if (!first) return chat;
  return { ...chat, pages: [{ ...first, messages: [...first.messages, message] }, ...rest] };
}

/**
 * The server has the reply (`realId`): the stand-in takes its id, so the next refresh replaces it in place. If
 * a live update brought the real one already, or it wasn't sent (`realId` null), the stand-in goes.
 */
export function settleStandIn(chat: Chat, standInId: string, realId: string | null): Chat {
  const arrived = !realId || chat.pages.some((p) => p.messages.some((m) => m.id === realId));
  return {
    ...chat,
    pages: chat.pages.map((p) => ({
      ...p,
      messages: arrived
        ? p.messages.filter((m) => m.id !== standInId)
        : p.messages.map((m) => (m.id === standInId ? { ...m, id: realId } : m)),
    })),
  };
}

/** One message as it is now, everything else left as it was. */
function changeMessage(chat: Chat, messageId: string, change: (m: Message) => Message): Chat {
  return {
    ...chat,
    pages: chat.pages.map((p) =>
      p.messages.some((m) => m.id === messageId)
        ? { ...p, messages: p.messages.map((m) => (m.id === messageId ? change(m) : m)) }
        : p,
    ),
  };
}

/** Our reaction on a message: another one in its place, or none with "". */
export const setReaction = (chat: Chat, messageId: string, emoji: string) =>
  changeMessage(chat, messageId, (m) => ({
    ...m,
    reactions: [...m.reactions.filter((r) => !r.mine), ...(emoji ? [{ emoji, by: null, mine: true }] : [])],
  }));

/** Translations that came in, kept with their messages as the server keeps them. */
export const setTranslations = (
  chat: Chat,
  to: string,
  all: Record<string, { text: string | null; language: string }>,
) =>
  Object.entries(all).reduce(
    (c, [id, one]) =>
      changeMessage(c, id, (m) => ({
        ...m,
        content: {
          ...m.content,
          translations: { ...(m.content.translations as object | undefined), [to]: one },
        },
      })),
    chat,
  );

export const setStar = (chat: Chat, messageId: string, starred: boolean) =>
  changeMessage(chat, messageId, (m) => ({ ...m, starred }));
