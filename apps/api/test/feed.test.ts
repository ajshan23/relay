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
    // "secret" chats are for Asha only.
    allowed: (a, event) => {
      checks++;
      return !("conversationId" in event && event.conversationId.startsWith("secret")) || a.userId === "asha";
    },
  });
  const open = async (over: Partial<Tab> = {}) => {
    const writes: string[] = [];
    let closed = false;
    const access = person("omar");
    const leave = await feeds.open("org", {
      branchId: null,
      access: () => access,
      write: async (text) => writes.push(text),
      close: () => {
        closed = true;
      },
      ...over,
    });
    return {
      writes,
      leave,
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
  const send = (e: InboxEvent) => publish(JSON.stringify(e));
  return {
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
});
