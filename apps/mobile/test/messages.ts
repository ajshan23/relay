import type { Message } from "@relay/core/inbox-types";

/** A message for tests; `at` is minutes after noon on 5 January 2027. */
export function message(id: string, at: number, more: Partial<Message> = {}): Message {
  return {
    id,
    direction: "inbound",
    senderType: "contact",
    sender: { kind: "contact", id: "c1", name: "Priya" },
    type: "text",
    content: { type: "text", text: id },
    status: "received",
    error: null,
    sentAt: new Date(2027, 0, 5, 12, at).toISOString(),
    deliveredAt: null,
    readAt: null,
    attachments: [],
    reactions: [],
    replyTo: null,
    receipts: null,
    ...more,
  };
}

export const ours: Partial<Message> = {
  direction: "outbound",
  sender: { kind: "user", id: "u1", name: "Asha" },
  status: "sent",
};
