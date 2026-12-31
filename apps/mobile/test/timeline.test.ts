import assert from "node:assert/strict";
import { it } from "node:test";
import { timeline } from "../src/lib/timeline";
import { message, ours } from "./messages";

const noon = new Date(2027, 0, 5, 12, 0).getTime();
const show = (items: ReturnType<typeof timeline>) =>
  items.map((i) =>
    i.kind === "message"
      ? `${i.message.id}${i.first ? " first" : ""}${i.last ? " last" : ""}`
      : i.kind === "day"
        ? `[${i.label}]`
        : `[${i.count} unread]`,
  );

it("is newest first, with days and runs of one sender", () => {
  const list = [
    message("old", -24 * 60),
    message("a", 0),
    message("b", 1),
    message("reply", 2, ours),
    message("much later", 30, ours),
  ];
  assert.deepEqual(show(timeline(list, null, new Date(2027, 0, 5, 18))), [
    "much later first last",
    "reply first last",
    "b last",
    "a first",
    "[Today]",
    "old first last",
    "[Yesterday]",
  ]);
});

it("marks where the unread ones start, until you reply", () => {
  const list = [message("seen", 0), message("new1", 10), message("new2", 11)];
  const visit = { lastReadAt: new Date(noon + 5 * 60_000).toISOString(), openedAt: noon + 20 * 60_000 };
  assert.deepEqual(show(timeline(list, visit, new Date(noon))).slice(0, 3), [
    "new2 last",
    "new1 first",
    "[2 unread]",
  ]);
  const answered = [...list, message("reply", 25, ours)];
  assert.ok(!show(timeline(answered, visit, new Date(noon))).some((x) => x.includes("unread")));
  // One that came in while you were looking isn't "unread".
  const during = [message("seen", 0), message("live", 21)];
  assert.ok(!show(timeline(during, visit, new Date(noon))).some((x) => x.includes("unread")));
});
