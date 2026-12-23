import type { InboxEvent } from "@relay/core";
import type { Access } from "@relay/core/permissions";

/*
 * Live updates from Redis to the open tabs, built for many of both: each event is read and looked up
 * once however many tabs there are, each tab gets what happened in the last moment as one write, and a
 * tab that stopped reading is let go instead of filling the memory.
 */

/** The first update after a quiet moment goes at once; the next ones wait this long to go together. */
export const GATHER_MS = 100;
/** A tab this far behind is closed: its browser reconnects and refreshes everything. */
const MAX_WAITING = 2_000;
const MAX_WRITE_MS = 15_000;

export type ChatInfo = {
  orgId: string;
  branchId: string | null;
  channelId: string;
  assignedUserId: string | null;
};

/** An event ready to hand out: its text for the wire, and what it replaces when a newer one comes. */
type Prepared = { event: InboxEvent; key: string; text: string; info: ChatInfo | null; urgent: boolean };

/** Two updates with the same key say the same thing ("this chat changed"): only the last is sent. */
function keyOf(event: InboxEvent): string {
  switch (event.type) {
    case "conversation.updated":
      return `c:${event.conversationId}`;
    case "message.updated":
      return `m:${event.messageId}`;
    case "conversation.read":
      return `r:${event.conversationId}:${event.userId}`;
    case "presence":
      return `p:${event.conversationId}:${event.userId}`;
    case "mention":
      return `n:${event.messageId}:${event.userId}`;
    // Every step of a call counts: ringing, picked up, ended.
    case "call.updated":
      return `v:${event.callId}:${event.status}`;
    case "template.updated":
      return `t:${event.templateId}`;
  }
}

export type Tab = {
  /** The branch the tab shows; null for all of them. */
  branchId: string | null;
  /** What the person may see now; null once they were removed from the business. */
  access: () => Access | null;
  /** Sends text to the browser; resolves when it was taken. */
  write: (text: string) => Promise<unknown>;
  /** Ends the stream; the browser reconnects. */
  close: () => void;
};

type OpenTab = {
  tab: Tab;
  waiting: Map<string, string>;
  timer: NodeJS.Timeout | null;
  wroteAt: number;
  writingSince: number | null;
};

export function createFeeds({
  listen,
  chat,
  allowed,
}: {
  /** Calls back with every message for the organization; resolves to a function that stops it. */
  listen: (orgId: string, onMessage: (raw: string) => void) => Promise<() => void>;
  /** Who may hear about a chat depends on its branch, number and assignee. */
  chat: (conversationId: string) => Promise<ChatInfo | null>;
  allowed: (access: Access, event: InboxEvent, info: ChatInfo | null) => boolean;
}) {
  type Feed = { tabs: Set<OpenTab>; ready: Promise<() => void>; line: Promise<void> };
  const feeds = new Map<string, Feed>();
  let dropped = 0;

  function send(t: OpenTab) {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    // One write at a time; what comes meanwhile goes with the next.
    if (t.writingSince !== null || !t.waiting.size) return;
    const text = [...t.waiting.values()].join("");
    t.waiting.clear();
    t.wroteAt = Date.now();
    t.writingSince = t.wroteAt;
    void t.tab
      .write(text)
      .catch(() => undefined)
      .then(() => {
        t.writingSince = null;
        if (t.waiting.size) later(t);
      });
  }

  function later(t: OpenTab) {
    if (t.timer) return;
    t.timer = setTimeout(() => send(t), Math.max(0, t.wroteAt + GATHER_MS - Date.now()));
  }

  function offer(t: OpenTab, p: Prepared) {
    // Moved to the end, so the order is that of the newest of each.
    t.waiting.delete(p.key);
    t.waiting.set(p.key, p.text);
    const full = t.waiting.size > MAX_WAITING;
    // Behind only while an earlier write is still going; a big burst alone just goes out now.
    if (t.writingSince !== null && (full || Date.now() - t.writingSince > MAX_WRITE_MS)) {
      dropped++;
      t.waiting.clear();
      t.tab.close();
      return;
    }
    if (p.urgent || full || Date.now() - t.wroteAt >= GATHER_MS) send(t);
    else later(t);
  }

  function deliver(feed: Feed, p: Prepared) {
    // A person's tabs share one access object, so each person is checked once per event.
    const seen = new Map<Access, boolean>();
    const branchId = p.event.type === "template.updated" ? undefined : p.event.branchId;
    for (const t of feed.tabs) {
      // Templates belong to the whole business; anything else only to the branch on screen.
      if (t.tab.branchId && branchId !== undefined && branchId !== t.tab.branchId) continue;
      const access = t.tab.access();
      if (!access) continue;
      let ok = seen.get(access);
      if (ok === undefined) {
        ok = allowed(access, p.event, p.info);
        seen.set(access, ok);
      }
      if (ok) offer(t, p);
    }
  }

  function onMessage(feed: Feed, raw: string) {
    let event: InboxEvent;
    try {
      event = JSON.parse(raw) as InboxEvent;
    } catch {
      return; // A malformed hint is dropped; the next one refreshes the view anyway.
    }
    // Lookups run side by side, but events are handed out in the order they came.
    const info = event.type === "template.updated" ? Promise.resolve(null) : chat(event.conversationId);
    info.catch(() => undefined);
    feed.line = feed.line
      .then(async () =>
        deliver(feed, {
          event,
          key: keyOf(event),
          text: `event: ${event.type}\ndata: ${raw}\n\n`,
          info: await info,
          // A ringing phone can't wait.
          urgent: event.type === "call.updated",
        }),
      )
      .catch((err) => console.warn("live event not handed out", (err as Error).message));
  }

  return {
    /** Starts sending the organization's updates to a tab; returns a function that stops it. */
    async open(orgId: string, tab: Tab) {
      let feed = feeds.get(orgId);
      if (!feed) {
        const made: Feed = { tabs: new Set(), line: Promise.resolve(), ready: Promise.resolve(() => {}) };
        made.ready = listen(orgId, (raw) => onMessage(made, raw));
        feeds.set(orgId, made);
        feed = made;
      }
      const mine = feed;
      const t: OpenTab = { tab, waiting: new Map(), timer: null, wroteAt: 0, writingSince: null };
      mine.tabs.add(t);
      const leave = () => {
        if (t.timer) clearTimeout(t.timer);
        t.waiting.clear();
        if (!mine.tabs.delete(t) || mine.tabs.size) return;
        if (feeds.get(orgId) === mine) feeds.delete(orgId);
        void mine.ready.then((stop) => stop()).catch(() => undefined);
      };
      try {
        await mine.ready;
      } catch (err) {
        leave();
        throw err;
      }
      return leave;
    },
    stats: () => ({ tabs: [...feeds.values()].reduce((n, f) => n + f.tabs.size, 0), tabsLetGo: dropped }),
  };
}
