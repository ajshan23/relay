import { dayLabel } from "@relay/core/inbox-format";
import type { Message } from "@relay/core/inbox-types";

export type TimelineItem =
  | { kind: "day"; key: string; label: string }
  | { kind: "unread"; key: string; count: number }
  /** `first` and `last` of a run from one sender: the first shows the name, the last gets the corner. */
  | { kind: "message"; key: string; message: Message; first: boolean; last: boolean };

/** When this chat was looked at before now, and when it was opened. */
export type Visit = { lastReadAt: string | null; openedAt: number };

const RUN_MS = 5 * 60_000;
const sameDay = (a: Message, b: Message) =>
  new Date(a.sentAt).toDateString() === new Date(b.sentAt).toDateString();

/** Two messages in a row from one sender, close together. A note between replies starts a new run. */
function sameRun(a: Message | undefined, b: Message | undefined) {
  return (
    !!a &&
    !!b &&
    a.direction === b.direction &&
    a.type !== "note" &&
    b.type !== "note" &&
    (a.sender.id ?? a.sender.name) === (b.sender.id ?? b.sender.name) &&
    Math.abs(Date.parse(a.sentAt) - Date.parse(b.sentAt)) < RUN_MS &&
    sameDay(a, b)
  );
}

/** Where the customer messages you hadn't seen start, and how many. Replying means you've caught up. */
function unreadFrom(messages: Message[], visit: Visit | null) {
  if (!visit) return null;
  const since = visit.lastReadAt ? Date.parse(visit.lastReadAt) : Number.NEGATIVE_INFINITY;
  const fresh = messages.filter((m) => {
    const at = Date.parse(m.sentAt);
    return m.direction === "inbound" && at > since && at <= visit.openedAt;
  });
  const replied = messages.some(
    (m) => m.direction === "outbound" && m.type !== "note" && Date.parse(m.sentAt) > visit.openedAt,
  );
  return fresh[0] && !replied ? { id: fresh[0].id, count: fresh.length } : null;
}

/** A chat as the screen draws it, newest first (the list is upside down, so it opens at the end). */
export function timeline(messages: Message[], visit: Visit | null, now = new Date()): TimelineItem[] {
  const unread = unreadFrom(messages, visit);
  const items: TimelineItem[] = [];
  messages.forEach((message, i) => {
    const before = messages[i - 1];
    if (!before || !sameDay(before, message))
      items.push({ kind: "day", key: `day-${message.id}`, label: dayLabel(message.sentAt, now) });
    if (unread?.id === message.id) items.push({ kind: "unread", key: "unread", count: unread.count });
    items.push({
      kind: "message",
      key: message.id,
      message,
      first: !sameRun(before, message),
      last: !sameRun(message, messages[i + 1]),
    });
  });
  return items.reverse();
}
