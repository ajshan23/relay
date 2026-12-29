import type { InboxEvent } from "@relay/core";
import type { Access } from "@relay/core/permissions";

/*
 * Live updates from Redis to the open tabs, built for many of both: each event is read and looked up
 * once however many tabs there are, each tab gets what happened in the last moment as one write, and a
 * tab that stopped reading is let go instead of filling the memory.
 *
 * A tab that was away for a moment (a deploy, a network change) says which event it had last and gets the
 * ones after it from the organization's log in Redis. When that isn't possible it's told to load
 * everything again.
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
type Prepared = {
  id: string | null;
  event: InboxEvent;
  key: string;
  text: string;
  info: ChatInfo | null;
  urgent: boolean;
};

/** Two updates with the same key say the same thing ("this chat changed"): only the last is sent. */
function keyOf(event: InboxEvent): string {
  switch (event.type) {
    case "conversation.updated":
      return `c:${event.conversationId}`;
    case "message.updated":
      // New ticks replace older ticks, never "something else about this message changed".
      return `${event.tick ? "k" : "m"}:${event.messageId}`;
    case "conversation.read":
      return `r:${event.conversationId}:${event.userId}`;
    case "presence":
      return `p:${event.conversationId}:${event.userId}`;
    // Several messages in a moment make one notification: the newest.
    case "team.needed":
      return `w:${event.conversationId}`;
    case "mention":
      return `n:${event.messageId}:${event.userId}`;
    // Every step of a call counts: ringing, picked up, ended.
    case "call.updated":
      return `v:${event.callId}:${event.status}`;
    case "template.updated":
      // The news that it moved isn't replaced by a plain change right after it.
      return `t:${event.templateId}${event.moved ? ":moved" : ""}`;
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
  /** Still catching up: updates wait until it has. */
  held: boolean;
  waiting: Map<string, string>;
  timer: NodeJS.Timeout | null;
  wroteAt: number;
  writingSince: number | null;
};

export function createFeeds({
  listen,
  chat,
  allowed,
  log,
}: {
  /** Calls back with every message for the organization; resolves to a function that stops it. */
  listen: (orgId: string, onMessage: (raw: string) => void) => Promise<() => void>;
  /** Who may hear about a chat depends on its branch, number and assignee. */
  chat: (conversationId: string) => Promise<ChatInfo | null>;
  allowed: (access: Access, event: InboxEvent, info: ChatInfo | null) => boolean;
  /**
   * The organization's kept events after `since`, oldest first; null when some may be missing (or there
   * is no `since`). `cursor`: the newest event's place, null when nothing is kept.
   */
  log: (orgId: string, since: string | null) => Promise<{ after: string[] | null; cursor: string | null }>;
}) {
  type Feed = {
    tabs: Set<OpenTab>;
    ready: Promise<() => void>;
    line: Promise<void>;
    /** The log place of the last event handed out here. */
    place: string | null;
  };
  const feeds = new Map<string, Feed>();
  let dropped = 0;

  function send(t: OpenTab) {
    if (t.timer) clearTimeout(t.timer);
    t.timer = null;
    // One write at a time; what comes meanwhile goes with the next.
    if (t.held || t.writingSince !== null || !t.waiting.size) return;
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
    if (t.held) return;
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

  /** Templates belong to the whole business; anything else only to the branch on screen. */
  const onScreen = (tab: Tab, event: InboxEvent) =>
    !tab.branchId || event.type === "template.updated" || event.branchId === tab.branchId;

  function deliver(feed: Feed, p: Prepared) {
    // A person's tabs share one access object, so each person is checked once per event.
    const seen = new Map<Access, boolean>();
    for (const t of feed.tabs) {
      if (!onScreen(t.tab, p.event)) continue;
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

  /** Reads one message from Redis and looks its chat up. Null when it makes no sense. */
  async function prepare(raw: string): Promise<Prepared | null> {
    let event: InboxEvent & { _id?: string };
    try {
      event = JSON.parse(raw) as InboxEvent & { _id?: string };
    } catch {
      return null; // A malformed hint is dropped; the next one refreshes the view anyway.
    }
    const id = event._id ? `id: ${event._id}\n` : "";
    return {
      id: event._id ?? null,
      event,
      key: keyOf(event),
      text: `event: ${event.type}\n${id}data: ${raw}\n\n`,
      info: event.type === "template.updated" ? null : await chat(event.conversationId),
      // A ringing phone can't wait.
      urgent: event.type === "call.updated",
    };
  }

  function onMessage(feed: Feed, raw: string) {
    // Lookups run side by side, but events are handed out in the order they came.
    const prepared = prepare(raw);
    prepared.catch(() => undefined);
    feed.line = feed.line
      .then(async () => {
        const p = await prepared;
        if (!p) return;
        deliver(feed, p);
        feed.place = p.id ?? feed.place;
      })
      .catch((err) => console.warn("live event not handed out", (err as Error).message));
  }

  return {
    /**
     * Starts collecting the organization's updates for a tab, from the event `since` on. `complete` says
     * whether nothing is missing since then. Nothing is written until start().
     */
    async open(orgId: string, tab: Tab, since: string | null = null) {
      let feed = feeds.get(orgId);
      if (!feed) {
        const made: Feed = {
          tabs: new Set(),
          line: Promise.resolve(),
          place: null,
          ready: Promise.resolve(() => {}),
        };
        made.ready = listen(orgId, (raw) => onMessage(made, raw));
        feeds.set(orgId, made);
        feed = made;
      }
      const mine = feed;
      const t: OpenTab = { tab, held: true, waiting: new Map(), timer: null, wroteAt: 0, writingSince: null };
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
        // Read after listening began, so an event is in the log, or on its way here, or both.
        const { after, cursor } = await log(orgId, since);
        const missed = after ? await Promise.all(after.map(prepare)) : [];
        const access = tab.access();
        const live = [...t.waiting];
        t.waiting.clear();
        for (const p of missed)
          if (p && access && onScreen(tab, p.event) && allowed(access, p.event, p.info)) offer(t, p);
        // Then what came in meanwhile; the same event twice is one.
        for (const [key, text] of live) {
          t.waiting.delete(key);
          t.waiting.set(key, text);
        }
        return {
          leave,
          complete: after !== null,
          cursor,
          start() {
            t.held = false;
            send(t);
          },
          /**
           * Says "still here", with the place reached: events not meant for this tab count too, so it
           * isn't sent back to an old place after a quiet hour.
           */
          ping() {
            if (t.held) return;
            const { place } = mine;
            t.waiting.delete("ping");
            t.waiting.set("ping", `event: ping\n${place ? `id: ${place}\n` : ""}data: {}\n\n`);
            send(t);
          },
        };
      } catch (err) {
        leave();
        throw err;
      }
    },
    stats: () => ({ tabs: [...feeds.values()].reduce((n, f) => n + f.tabs.size, 0), tabsLetGo: dropped }),
  };
}
