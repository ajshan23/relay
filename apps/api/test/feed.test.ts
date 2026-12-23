import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { InboxEvent } from "@relay/core";
import type { Access } from "@relay/core/permissions";
import { type ChatInfo, createFeeds, GATHER_MS, type Tab } from "../src/modules/events/feed";

/* Handing live updates to open tabs (modules/events/feed.ts), without Redis or a database. */

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const person = (userId: string) => ({ orgId: "org", userId }) as unknown as Access;

function setup(over: { chatMs?: (id: string) => number } = {}) {
  let publish: (raw: string) => void = () => {};
  let listening = 0;
  let lookups = 0;
  let checks = 0;
  /** The kept events, as [place, event]. */
  const kept: [string, InboxEvent][] = [];
  const feeds = createFeeds({
    listen: async (_org, onMessage) => {
      listening++;
      publish = onMessage;
      return () => {
        listening--;
      };
    },
    chat: async (id): Promise<ChatInfo | null> => {
      lookups++;
      await wait(over.chatMs?.(id) ?? 0);
      return { orgId: "org", branchId: "b1", channelId: "ch", assignedUserId: null };
    },
    log: async (_org, since) => {
      const at = kept.findIndex(([id]) => id === since);
      return {
        after: at < 0 ? null : kept.slice(at + 1).map(([id, e]) => JSON.stringify({ _id: id, ...e })),
        cursor: kept.at(-1)?.[0] ?? null,
      };
    },
    // "secret" chats are for Asha only.
    allowed: (a, event) => {
      checks++;
      return !("conversationId" in event && event.conversationId.startsWith("secret")) || a.userId === "asha";
    },
  });
  const open = async (over: Partial<Tab> = {}, since: string | null = null, start = true) => {
    const writes: string[] = [];
    let closed = false;
    const access = person("omar");
    const opened = await feeds.open(
      "org",
      {
        branchId: null,
        access: () => access,
        write: async (text) => writes.push(text),
        close: () => {
          closed = true;
        },
        ...over,
      },
      since,
    );
    if (start) opened.start();
    return {
      ...opened,
      writes,
      closed: () => closed,
      /** Event names and ids received, in order. */
      got: () =>
        [...writes.join("").matchAll(/^data: (.*)$/gm)].map((m) => {
          const e = JSON.parse(m[1] ?? "{}") as {
            messageId?: string;
            conversationId?: string;
            status?: string;
          };
          return e.status ?? e.messageId ?? e.conversationId;
        }),
    };
  };
  const send = (e: InboxEvent, id?: string) => {
    if (id) kept.push([id, e]);
    publish(JSON.stringify(id ? { _id: id, ...e } : e));
  };
  return {
    kept,
    feeds,
    open,
    send,
    raw: (r: string) => publish(r),
    counts: () => ({ listening, lookups, checks }),
  };
}
const chat = (id: string, branchId = "b1"): InboxEvent => ({
  type: "conversation.updated",
  conversationId: id,
  branchId,
});
const tick = (messageId: string, conversationId = "c1"): InboxEvent => ({
  type: "message.updated",
  conversationId,
  branchId: "b1",
  messageId,
});

describe("live updates to tabs", () => {
  it("sends the first at once, and a burst as one write without repeats", async () => {
    const s = setup();
    const tab = await s.open();
    s.send(chat("c1"));
    await wait(20);
    assert.deepEqual(tab.got(), ["c1"]);
    for (let i = 0; i < 50; i++) s.send(chat(`c${i % 5}`));
    s.send(tick("m1"));
    await wait(GATHER_MS + 40);
    assert.equal(tab.writes.length, 2);
    assert.deepEqual(tab.got(), ["c1", "c0", "c1", "c2", "c3", "c4", "m1"]);
  });

  it("keeps the order when one chat takes longer to look up", async () => {
    const s = setup({ chatMs: (id) => (id === "slow" ? 40 : 0) });
    const tab = await s.open();
    s.send(chat("slow"));
    s.send(chat("quick"));
    await wait(GATHER_MS + 80);
    assert.deepEqual(tab.got(), ["slow", "quick"]);
  });

  it("gives each person only what they may see, checking once per person", async () => {
    const s = setup();
    const omar = person("omar");
    const asha = person("asha");
    const tabs = await Promise.all([
      ...Array.from({ length: 20 }, () => s.open({ access: () => omar })),
      s.open({ access: () => asha }),
    ]);
    s.send(chat("secret1"));
    await wait(20);
    assert.deepEqual(tabs.at(-1)?.got(), ["secret1"]);
    assert.ok(tabs.slice(0, -1).every((t) => !t.writes.length));
    assert.deepEqual(s.counts(), { listening: 1, lookups: 1, checks: 2 });
  });

  it("sends a branch's tab only that branch, and templates to everyone", async () => {
    const s = setup();
    const tab = await s.open({ branchId: "b1" });
    s.send(chat("elsewhere", "b2"));
    s.send(chat("here", "b1"));
    s.send({ type: "template.updated", templateId: "t1" });
    await wait(GATHER_MS + 40);
    assert.equal(tab.got().length, 2);
    assert.equal(tab.got()[0], "here");
  });

  it("goes quiet for someone removed from the business", async () => {
    const s = setup();
    let now: Access | null = person("omar");
    const tab = await s.open({ access: () => now });
    now = null;
    s.send(chat("c1"));
    await wait(20);
    assert.equal(tab.writes.length, 0);
  });

  it("sends every step of a call at once", async () => {
    const s = setup();
    const tab = await s.open();
    const call = (status: "ringing" | "active" | "ended"): InboxEvent => ({
      type: "call.updated",
      conversationId: "c1",
      branchId: "b1",
      channelId: "ch",
      callId: "call1",
      status,
      direction: "inbound",
    });
    s.send(chat("c1"));
    await wait(5);
    s.send(call("ringing"));
    await wait(10);
    assert.deepEqual(tab.got(), ["c1", "ringing"]);
    s.send(call("active"));
    s.send(call("ended"));
    await wait(GATHER_MS + 40);
    assert.deepEqual(tab.got(), ["c1", "ringing", "active", "ended"]);
  });

  it("lets go of a tab that stopped reading, and the others carry on", async () => {
    const s = setup();
    const stuck = await s.open({ write: () => new Promise(() => {}) });
    const fine = await s.open();
    s.send(chat("c1"));
    await wait(10);
    for (let i = 0; i < 2100; i++) s.send(tick(`m${i}`));
    await wait(GATHER_MS + 100);
    assert.equal(stuck.closed(), true);
    assert.equal(fine.closed(), false);
    assert.equal(new Set(fine.got()).size, 2101);
    assert.equal(s.feeds.stats().tabsLetGo, 1);
  });

  it("stops listening when the last tab leaves, and survives nonsense", async () => {
    const s = setup();
    const a = await s.open();
    const b = await s.open();
    s.raw("not json");
    s.send(chat("c1"));
    await wait(20);
    assert.deepEqual(a.got(), ["c1"]);
    a.leave();
    assert.equal(s.counts().listening, 1);
    b.leave();
    b.leave();
    await wait(5);
    assert.equal(s.counts().listening, 0);
  });

  it("gives a returning tab exactly what it missed, in order, then carries on", async () => {
    const s = setup();
    const first = await s.open();
    s.send(chat("c1"), "1-0");
    s.send(chat("c2"), "2-0");
    await wait(GATHER_MS + 40);
    assert.match(first.writes.join(""), /^id: 2-0$/m);
    first.leave();
    s.kept.push(["3-0", chat("c3")], ["4-0", chat("secret1")], ["5-0", chat("c1")]);

    const back = await s.open({}, "2-0", false);
    assert.equal(back.complete, true);
    // Something happens before it starts: c3 again, newer.
    s.send(chat("c3"), "6-0");
    await wait(10);
    assert.equal(back.writes.length, 0, "nothing before start");
    back.start();
    await wait(20);
    assert.deepEqual(back.got(), ["c1", "c3"], "each once, the newest last, and nothing it may not see");
    s.send(chat("c4"), "7-0");
    await wait(GATHER_MS + 40);
    assert.deepEqual(back.got(), ["c1", "c3", "c4"]);
  });

  it("says so when it can't know what was missed", async () => {
    const s = setup();
    s.kept.push(["8-0", chat("c1")], ["9-0", chat("c2")]);
    const old = await s.open({}, "1-0");
    assert.equal(old.complete, false);
    assert.equal(old.cursor, "9-0");
    assert.equal((await s.open()).complete, false);
  });

  it("keeps a quiet tab's place up to date", async () => {
    const s = setup();
    const tab = await s.open();
    s.send(chat("secret1"), "5-0");
    await wait(20);
    assert.equal(tab.writes.length, 0);
    tab.ping();
    assert.match(tab.writes.join(""), /^event: ping\nid: 5-0\n/);
  });

  it("never lets new ticks hide another change of the same message", async () => {
    const s = setup();
    const tab = await s.open();
    s.send(chat("c1"));
    await wait(10);
    s.send(tick("m1"));
    for (const status of ["sent", "delivered", "read"] as const)
      s.send({
        type: "message.updated",
        conversationId: "c1",
        branchId: "b1",
        messageId: "m1",
        tick: { status, deliveredAt: null, readAt: null },
      });
    await wait(GATHER_MS + 40);
    const said = tab.writes.slice(1).join("");
    assert.equal(said.split("event: message.updated").length - 1, 2);
    assert.match(said, /"status":"read"/);
    assert.doesNotMatch(said, /"status":"delivered"/);
  });
});
