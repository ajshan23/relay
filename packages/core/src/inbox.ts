/*
 * Shared inbox pieces used by the API and the worker: the short preview a conversation list shows,
 * and the live events that tell open browsers something changed.
 *
 * Events are small hints ("conversation X changed"), never the data itself: the browser refetches
 * what it shows, so access rules stay in one place (the API's read routes).
 */

export type MessagePreview = {
  type: string;
  text: string | null;
  direction: "inbound" | "outbound";
  senderName: string | null;
};

/** One line of text for a message in Relay's normalized shape, or null when nothing readable. */
export function previewText(content: Record<string, unknown>): string | null {
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const media = content.media as Record<string, unknown> | undefined;
  switch (content.type) {
    case "text":
      return str(content.text);
    case "reaction":
      return str(content.emoji);
    case "location":
      return str(content.name) ?? str(content.address);
    case "button":
      return str(content.text);
    case "interactive": {
      if (content.kind === "call_permission_reply")
        return content.response === "accept" ? "Allowed calls" : "Didn't allow calls";
      // Catalogue items we showed: name and price, so the AI agent's history says what was shown.
      const items = Array.isArray(content.items)
        ? (content.items as { title?: string; priceText?: string | null }[])
        : [];
      if (items.length) {
        const shown = items
          .map((i) => `${i.title ?? ""}${i.priceText ? ` (${i.priceText})` : ""}`)
          .join("; ");
        return [str(content.body), `[Showed: ${shown}]`].filter(Boolean).join("\n");
      }
      return str(content.title) ?? str(content.name) ?? str(content.body);
    }
    case "order":
      return str(content.text);
    case "email": {
      // "Subject — first words", so the list shows what the email is about.
      const subject = str(content.subject);
      const text = str(content.text)?.replace(/\s+/g, " ") ?? null;
      return [subject, text].filter(Boolean).join(" — ") || null;
    }
    case "template":
      return str(content.body);
    case "call":
      return callLabel(content);
    default: {
      if (!media) return str(content.caption);
      // A voice message's file name ("voice-note.ogg") is ours, not something a person wrote.
      return str(media.caption) ?? (content.voice === true ? null : str(media.fileName));
    }
  }
}

/** A username as people read it: "@asha", an email address or "Visitor 4F2A" as it is. */
export const showUsername = (username: string | null | undefined): string | null =>
  username ? (/[@ ]/.test(username) ? username : `@${username}`) : null;

export type CallStatus = "ringing" | "connecting" | "active" | "ended" | "missed" | "rejected" | "failed";

/** How a call reads in the chat list and in history: "Voice call", "Missed voice call"... */
export function callLabel(content: Record<string, unknown>): string {
  const status = content.status as CallStatus | undefined;
  const outbound = content.direction === "outbound";
  switch (status) {
    case "ringing":
    case "connecting":
      return outbound ? "Calling…" : "Incoming voice call";
    case "active":
      return "Voice call in progress";
    case "missed":
      return outbound ? "No answer" : "Missed voice call";
    case "rejected":
      return outbound ? "Call declined" : "Declined voice call";
    case "failed":
      return "Call failed";
    default:
      return "Voice call";
  }
}

export function messagePreview(
  type: string,
  content: Record<string, unknown>,
  direction: "inbound" | "outbound",
  senderName: string | null = null,
): MessagePreview {
  // A customer's answer to "May we call you?" reads as plain words in the list, not as a "Reply".
  const kind = type === "interactive" && content.kind === "call_permission_reply" ? "call_permission" : type;
  return { type: kind, text: previewText(content)?.slice(0, 160) ?? null, direction, senderName };
}

/** What a teammate is doing in a conversation. "left" clears them. */
export type PresenceState = "viewing" | "typing" | "left";

/**
 * Channels with no reply window (email) still fill window_expires_at, with this far-away time, so
 * every "is the window open?" check treats their conversations as always open.
 */
export const ALWAYS_OPEN = new Date("2100-01-01T00:00:00.000Z");

/** Where an outgoing message got to, with the times it brought (ISO). */
export type MessageTick = {
  status: "sent" | "delivered" | "read" | "played";
  deliveredAt: string | null;
  readAt: string | null;
};

export type InboxEvent =
  /** Anything on the conversation changed: new message, assignee, status, window. */
  | { type: "conversation.updated"; conversationId: string; branchId: string | null }
  /** A message changed (status, attachment stored) without a new message arriving. */
  | {
      type: "message.updated";
      conversationId: string;
      branchId: string | null;
      messageId: string;
      /** Only its ticks moved, to this: the browser changes them on screen without asking again. */
      tick?: MessageTick;
    }
  /**
   * The team has something to look at: a customer wrote and nobody but the team will answer, or the AI
   * agent handed the chat over. For browser notifications; the browser asks for the words itself.
   */
  | {
      type: "team.needed";
      conversationId: string;
      branchId: string | null;
      /** The customer's message; null for a hand-over. */
      messageId: string | null;
    }
  /** One person read a conversation. Only that person's unread count changes. */
  | { type: "conversation.read"; conversationId: string; branchId: string | null; userId: string }
  /** A teammate opened, is typing in, or left a conversation. Only shown inside Relay. */
  | {
      type: "presence";
      conversationId: string;
      branchId: string | null;
      userId: string;
      name: string;
      state: PresenceState;
    }
  /** Someone @mentioned a teammate in an internal note. Only that teammate is told. */
  | {
      type: "mention";
      conversationId: string;
      branchId: string | null;
      userId: string;
      byName: string;
      messageId: string;
    }
  /**
   * A voice call started ringing, was picked up, or ended. Told to everyone who can reply in the chat;
   * the browser rings on "ringing" and stops on anything else.
   */
  | {
      type: "call.updated";
      conversationId: string;
      branchId: string | null;
      channelId: string;
      callId: string;
      status: CallStatus;
      /** inbound: the customer is calling (rings for the team); outbound: a teammate called them. */
      direction: "inbound" | "outbound";
    }
  /**
   * A template or its review state on a channel changed. Templates are organization-wide. `moved`: the
   * channel put it in another category, or says it will; the people who manage templates are told.
   */
  | { type: "template.updated"; templateId: string; moved?: boolean };

/** Anything with Redis's publish (an ioredis client). With eval, events are also kept for a while. */
export type Publisher = {
  publish(channel: string, message: string): Promise<unknown>;
  eval?(script: string, keys: number, ...args: (string | number)[]): Promise<unknown>;
};

/**
 * The organization's latest events, so a browser that was away for a moment gets exactly what it missed
 * instead of loading everything again. Short, because Redis memory is shared with the queues.
 */
export const eventLogKey = (organizationId: string) => `relay:events:${organizationId}`;
export const EVENT_LOG_MAX = 1_000;
export const EVENT_LOG_TTL_S = 5 * 60;

/**
 * Keeps the event and tells the listeners, with its place in the log as "_id" in front of the event.
 * KEYS: log, channel. ARGV: event, most to keep, seconds to keep.
 */
const KEEP_AND_TELL = `
local id = redis.call('XADD', KEYS[1], 'MAXLEN', '~', ARGV[2], '*', 'e', ARGV[1])
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('PUBLISH', KEYS[2], '{"_id":"' .. id .. '",' .. string.sub(ARGV[1], 2))
return id`;

export const inboxChannel = (organizationId: string) => `relay:org:${organizationId}`;

/** Tells every open inbox of the organization. Never throws: a missed hint only delays a refresh. */
export async function publishInboxEvent(redis: Publisher, organizationId: string, event: InboxEvent) {
  const text = JSON.stringify(event);
  try {
    // Who is typing right now is no news a minute later.
    if (redis.eval && event.type !== "presence") {
      await redis.eval(
        KEEP_AND_TELL,
        2,
        eventLogKey(organizationId),
        inboxChannel(organizationId),
        text,
        EVENT_LOG_MAX,
        EVENT_LOG_TTL_S,
      );
      return;
    }
    await redis.publish(inboxChannel(organizationId), text);
  } catch (err) {
    console.warn("inbox event not published", err);
  }
}
