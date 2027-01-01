import assert from "node:assert/strict";
import { it } from "node:test";
import { fromToday, newsIn, nobody, withNews } from "../src/lib/waiting";

const now = 1_800_000_000_000;
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const today = [
  { id: "a", title: "Priya", waitingSince: ago(42) },
  { id: "b", title: "Arjun", waitingSince: null },
];

it("shows what Today has, and no names on a phone that locks Relay", () => {
  const p = fromToday("br", today, true, now);
  assert.deepEqual([p.waiting, p.chats.map((c) => c.name)], [2, ["Priya", "Arjun"]]);
  assert.equal(now - (p.chats[0]?.since ?? 0), 42 * 60_000);
  const locked = fromToday("br", today, false, now);
  assert.deepEqual([locked.waiting, locked.chats.map((c) => c.name)], [2, ["", ""]]);
  assert.equal(fromToday("br", Array(9).fill(today[0]), true, now).chats.length, 4);
});

const data = { conversationId: "c", messageId: "m", branchId: "br", waiting: "3" };

it("finds the count in a notification, however the phone hands it over", () => {
  const want = { branchId: "br", waiting: 3, chatId: "c", name: "Leena" };
  const aps = { alert: { title: "Leena", body: "Hi" } };
  assert.deepEqual(newsIn({ data, aps }), want);
  assert.deepEqual(newsIn({ data: { body: data }, aps }), want);
  assert.deepEqual(
    newsIn({ data: { dataString: JSON.stringify(data) }, notification: { title: "Leena" } }),
    want,
  );
  assert.equal(newsIn({ data: { conversationId: "c" }, aps }), null);
  assert.equal(newsIn({ data: { branchId: "br", waiting: "many" } }), null);
  assert.equal(newsIn(null), null);
});

it("takes over the count, and adds who just wrote", () => {
  const was = fromToday("br", today, true, now - 60_000);
  const news = { branchId: "br", waiting: 3, chatId: "c", name: "Leena" };
  const next = withNews(was, news, now);
  assert.deepEqual(
    [next.waiting, next.chats.map((c) => c.name), next.at],
    [3, ["Priya", "Arjun", "Leena"], now],
  );
  // Somebody who waits already doesn't come twice; and an answer on the website makes it fewer.
  assert.equal(withNews(was, { ...news, chatId: "a", waiting: 2 }, now).chats.length, 2);
  assert.deepEqual(withNews(was, { ...news, waiting: 1 }, now).chats.length, 1);
  assert.equal(withNews(was, { ...news, branchId: "other" }, now), was);
  assert.equal(withNews(nobody, news, now), nobody);
  const locked = withNews(fromToday("br", today, false, now), news, now);
  assert.ok(locked.chats.every((c) => c.name === ""));
});
