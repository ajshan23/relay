import assert from "node:assert/strict";
import { it } from "node:test";
import { CHATS, choose, type Entry, toFetch, usable } from "../src/lib/kept-chats";

const now = Date.parse("2027-01-10T12:00:00Z");
const day = 86_400_000;
const message = (id: string, sentAt: string, pending = false) => ({
  id,
  sentAt,
  ...(pending ? { pending } : {}),
});
const messages = (id: string, sentAt: string): Entry => ({
  key: ["inbox", "messages", id],
  at: now,
  data: {
    pages: [
      {
        messages: [message(`${id}1`, "2027-01-01"), message(`${id}2`, sentAt), message("p", "2028", true)],
        nextBefore: "x",
      },
      { messages: [message("old", "2020")], nextBefore: null },
    ],
    pageParams: [null, "x"],
  },
});
const list = (q: string, view: string): Entry => ({
  key: ["inbox", "list", { branch: "b", view, q }],
  at: now,
  data: { pages: [1, 2, 3], pageParams: [null, "a", "b"] },
});

it("keeps the newest chats with their last page, and nothing that was still being sent", () => {
  const many = Array.from({ length: 40 }, (_, i) =>
    messages(`c${i}`, `2027-01-09T${String(i).padStart(2, "0")}`),
  );
  const s = choose(
    [
      ...many,
      { key: ["inbox", "chat", "c39"], at: now, data: {} },
      { key: ["inbox", "chat", "c1"], at: now, data: {} },
    ],
    "u",
    now,
  );
  const kept = s.entries.filter((e) => e.key[1] === "messages");
  assert.equal(kept.length, CHATS);
  assert.ok(kept.some((e) => e.key[2] === "c39") && !kept.some((e) => e.key[2] === "c1"));
  const data = kept[0]?.data as {
    pages: { messages: { id: string }[]; nextBefore: string }[];
    pageParams: unknown[];
  };
  assert.equal(data.pages.length, 1);
  assert.deepEqual(data.pageParams, [null]);
  assert.ok(data.pages[0]?.messages.every((m) => m.id !== "p"));
  // Older ones are still found when there's a signal.
  assert.equal(data.pages[0]?.nextBefore, "x");
  // What's known about a chat comes along only with its messages.
  assert.deepEqual(
    s.entries.filter((e) => e.key[1] === "chat").map((e) => e.key[2]),
    ["c39"],
  );
});

it("keeps the lists and Today, but not searches or anything else", () => {
  const other = (...key: unknown[]): Entry => ({ key, at: now, data: {} });
  const s = choose(
    [
      list("", "open"),
      list("priya", "all"),
      other("me"),
      other("inbox", "today", "b"),
      other("contacts"),
      other("file", "/x"),
    ],
    "u",
    now,
  );
  assert.deepEqual(
    s.entries.map((e) => e.key.slice(0, 2).join()),
    ["me", "inbox,today", "inbox,list"],
  );
  assert.equal((s.entries[2]?.data as { pages: unknown[] } | undefined)?.pages.length, 2);
});

it("gives it back only to the same person, and not when it's old", () => {
  const s = JSON.parse(JSON.stringify(choose([list("", "open")], "u", now)));
  assert.equal(usable(s, "u", now + day)?.length, 1);
  assert.equal(usable(s, "somebody else", now), null);
  assert.equal(usable(s, "u", now + 15 * day), null);
  assert.equal(usable({ ...s, version: 2 }, "u", now), null);
  for (const nonsense of [null, "x", 1, {}, []]) assert.equal(usable(nonsense, "u", now), null);
});

it("loads only chats that are new here or have something new", () => {
  const rows = ["a", "b", "c", "d"].map((id) => ({ id, activityAt: "2027-01-09T10" }));
  const here: Record<string, string> = { a: "2027-01-09T10", b: "2027-01-09T08" };
  assert.deepEqual(
    toFetch(rows, (id) => here[id] ?? null, 3),
    [
      { id: "b", have: true },
      { id: "c", have: false },
    ],
  );
});
