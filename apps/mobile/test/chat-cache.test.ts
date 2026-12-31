import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message } from "@relay/core/inbox-types";
import { addStandIn, type Chat, mergeNewest, moveTick, settleStandIn } from "../src/lib/chat-cache";
import { message, ours } from "./messages";

const chat = (...pages: Message[][]): Chat => ({
  pages: pages.map((messages, i) => ({ messages, nextBefore: i < pages.length - 1 ? "more" : null })),
  pageParams: pages.map(() => null),
});
const ids = (c: Chat | null) => c?.pages.map((p) => p.messages.map((m) => m.id));
const at = (id: string, minute: number, more?: Partial<Message>) => message(id, minute, more);

describe("Putting the newest page into an open chat", () => {
  it("adds what's new and keeps the older pages", () => {
    const now = chat([at("c", 3), at("d", 4)], [at("a", 1), at("b", 2)]);
    const merged = mergeNewest(now, { messages: [at("c", 3), at("d", 4), at("e", 5)], nextBefore: "c" });
    assert.deepEqual(ids(merged), [
      ["c", "d", "e"],
      ["a", "b"],
    ]);
  });

  it("drops a deleted note, but not a reply still being sent", () => {
    const now = chat([at("a", 1), at("note", 2), at("pending-1", 9, { ...ours, pending: true })]);
    const merged = mergeNewest(now, { messages: [at("a", 1), at("b", 3)], nextBefore: null });
    assert.deepEqual(ids(merged), [["a", "b", "pending-1"]]);
  });

  it("shows no message twice when the newest page reaches into an older one", () => {
    const now = chat([at("c", 3)], [at("a", 1), at("b", 2)]);
    const merged = mergeNewest(now, { messages: [at("b", 2), at("c", 3)], nextBefore: "b" });
    assert.deepEqual(merged?.pages.flatMap((p) => p.messages.map((m) => m.id)).sort(), ["a", "b", "c"]);
  });

  it("asks for everything again when there may be a gap", () => {
    const full = Array.from({ length: 50 }, (_, i) => at(`new${i}`, 100 + i));
    assert.equal(mergeNewest(chat([at("a", 1)]), { messages: full, nextBefore: "new0" }), null);
    // A message further back changed: the newest page doesn't have it.
    const now = chat([at("c", 3)], [at("a", 1)]);
    assert.equal(mergeNewest(now, { messages: [at("c", 3)], nextBefore: "c" }, ["a"]), null);
  });
});

describe("Ticks", () => {
  const tick = (status: Message["status"]) => ({ status, deliveredAt: null, readAt: null });
  it("only move forward", () => {
    const now = chat([at("a", 1, { ...ours, status: "delivered" })]);
    assert.equal(moveTick(now, "a", tick("read"))?.pages[0]?.messages[0]?.status, "read");
    assert.equal(moveTick(now, "a", tick("sent")), now);
  });
  it("of a failed or unknown message mean: fetch", () => {
    assert.equal(moveTick(chat([at("a", 1, { ...ours, status: "failed" })]), "a", tick("sent")), null);
    assert.equal(moveTick(chat([at("a", 1)]), "zzz", tick("sent")), null);
  });
});

describe("A reply on its way", () => {
  const sending = addStandIn(chat([at("a", 1)]), at("pending-1", 2, { ...ours, pending: true }));
  it("takes the server's id, and doesn't double when the real one came first", () => {
    assert.deepEqual(ids(settleStandIn(sending, "pending-1", "real")), [["a", "real"]]);
    const both = addStandIn(sending, at("real", 2, ours));
    assert.deepEqual(ids(settleStandIn(both, "pending-1", "real")), [["a", "real"]]);
  });
  it("goes when it wasn't sent", () => {
    assert.deepEqual(ids(settleStandIn(sending, "pending-1", null)), [["a"]]);
  });
});
