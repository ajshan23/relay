import type { ConversationPage, MessagePage } from "@relay/core/inbox-types";

/*
 * What of the inbox stays on the phone, to read it without a signal: the lists, Today, and the newest chats with
 * their last messages. Plain functions; where it's put is in kept.ts.
 */

export type Entry = { key: readonly unknown[]; data: unknown; at: number };
export type Snapshot = { version: 1; user: string; at: number; entries: Entry[] };

export const CHATS = 30;
const LISTS = 10;
/** Older than this it would only mislead. */
const DAYS = 14;

type Paged<T> = { pages: T[]; pageParams: unknown[] };
const isPaged = (x: unknown): x is Paged<unknown> => Array.isArray((x as Paged<unknown> | undefined)?.pages);
/** The first pages only: the rest is loaded again when somebody scrolls there. */
const firstPages = (x: Paged<unknown>, n: number) => ({
  pages: x.pages.slice(0, n),
  pageParams: x.pageParams.slice(0, n),
});

const newest = (x: Paged<MessagePage>) => x.pages[0]?.messages.findLast((m) => !m.pending)?.sentAt ?? "";

/** Picks it out of everything the app has loaded. */
export function choose(all: Entry[], user: string, now: number): Snapshot {
  const of = (...start: string[]) => all.filter((e) => start.every((s, i) => e.key[i] === s));
  const lists = of("inbox", "list")
    .filter((e) => isPaged(e.data) && (e.key[2] as { q?: string } | undefined)?.q === "")
    .sort((a, b) => b.at - a.at)
    .slice(0, LISTS)
    .map((e) => ({ ...e, data: firstPages(e.data as Paged<ConversationPage>, 2) }));
  const chats = of("inbox", "messages")
    .filter((e) => isPaged(e.data))
    .sort((a, b) => (newest(a.data as Paged<MessagePage>) < newest(b.data as Paged<MessagePage>) ? 1 : -1))
    .slice(0, CHATS)
    .map((e) => {
      const { pages, pageParams } = firstPages(e.data as Paged<MessagePage>, 1);
      return {
        ...e,
        data: {
          // What was still on its way isn't a message yet.
          pages: (pages as MessagePage[]).map((p) => ({
            ...p,
            messages: p.messages.filter((m) => !m.pending),
          })),
          pageParams,
        },
      };
    });
  const ids = new Set(chats.map((e) => e.key[2]));
  return {
    version: 1,
    user,
    at: now,
    entries: [
      ...all.filter((e) => e.key[0] === "me" && e.key.length === 1),
      ...of("inbox", "today"),
      ...of("inbox", "counts"),
      ...lists,
      ...of("inbox", "chat").filter((e) => ids.has(e.key[2])),
      ...chats,
    ],
  };
}

/** What was read back, if it's this person's and not too old. */
export function usable(kept: unknown, user: string, now: number): Entry[] | null {
  const s = kept as Snapshot | null;
  if (s?.version !== 1 || s.user !== user || !Array.isArray(s.entries)) return null;
  return now - s.at < DAYS * 86_400_000 && now >= s.at - 86_400_000 ? s.entries : null;
}

/** Which of the newest chats aren't here yet, or have something newer than what is. */
export function toFetch(
  rows: { id: string; activityAt: string }[],
  /** When the last message that's here was sent; null when the chat isn't here. */
  here: (id: string) => string | null,
  most: number,
): { id: string; have: boolean }[] {
  return rows
    .slice(0, most)
    .map(({ id, activityAt }) => ({ id, activityAt, last: here(id) }))
    .filter((c) => c.last === null || c.last < c.activityAt)
    .map(({ id, last }) => ({ id, have: last !== null }));
}
