/*
 * Outbound message status only moves forward: queued < sending < accepted < sent < delivered < read
 * < played (a voice note's first play, which implies read).
 * Webhooks can arrive out of order (read before delivered), so a lower status never overwrites a
 * higher one. failed is final, except that a later delivered or read proves the message arrived.
 */

export type StoredStatus =
  | "received"
  | "queued"
  | "sending"
  | "accepted"
  | "sent"
  | "delivered"
  | "read"
  | "played"
  | "failed";

const rank: Record<StoredStatus, number> = {
  received: 0,
  queued: 1,
  sending: 2,
  accepted: 3,
  sent: 4,
  delivered: 5,
  read: 6,
  played: 7,
  failed: 8,
};

/** WhatsApp "played": the first play of a voice note we sent (it also means read). */
export function toStoredStatus(status: "sent" | "delivered" | "read" | "played" | "failed"): StoredStatus {
  return status;
}

/** Whether moving from `current` to `next` is a real step forward. */
export function shouldApplyStatus(current: StoredStatus, next: StoredStatus): boolean {
  if (current === next) return false;
  if (current === "failed") return next === "delivered" || next === "read" || next === "played";
  if (next === "failed") return current !== "delivered" && current !== "read" && current !== "played";
  return rank[next] > rank[current];
}

/**
 * The statuses a message may have now for `next` to be a step forward. For the WHERE of an update, so
 * two receipts handled at the same moment can't undo each other (reading first, then writing, can).
 */
export function statusesBefore(next: StoredStatus): StoredStatus[] {
  return (Object.keys(rank) as StoredStatus[]).filter((current) => shouldApplyStatus(current, next));
}

/** End of the reply window after the customer's last message. */
export function windowExpiresAt(lastInboundAt: Date, windowHours: number): Date {
  return new Date(lastInboundAt.getTime() + windowHours * 60 * 60 * 1000);
}
