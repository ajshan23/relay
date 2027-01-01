import { callLabel, messagePreview } from "@relay/core/inbox";
import { kindWord } from "@relay/core/inbox-format";
import type { ConversationDetail, Message } from "@relay/core/inbox-types";
import { plainWords } from "./formatted-text";

/** Words for messages that aren't plain text. The same wording as the web's inbox/message-bubble.tsx. */

export const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

/** The AI agent's hand-over, from its note: the reason, then the summary it wrote for the team. */
export function handoffOf(m: Message): { reason: string; summary: string; call: boolean } | null {
  if (m.type !== "note" || m.senderType !== "ai_agent") return null;
  const match = (str(m.content.text) ?? "").match(/^.+? handed this (chat|call) over: ([\s\S]*)$/);
  const marked = m.content.handoff as { reason?: unknown; call?: unknown } | undefined;
  if (!match && !marked) return null;
  const [first = "", ...rest] = (match?.[2] ?? "").split("\n");
  return {
    reason: str(marked?.reason) ?? first.replace(/\.$/, ""),
    summary: rest.join("\n").trim(),
    call: marked?.call === true || match?.[1] === "call",
  };
}

/** "@[Priya Shah](user_1)" in a note reads "@Priya Shah". */
export const noteText = (m: Message) =>
  (str(m.content.text) ?? "").replace(/@\[([^\]]{1,80})\]\([\w-]{1,60}\)/g, "@$1");

/** How a call went: "Voice call · 2:05 · answered by Asha". */
export function callWords(m: Message): { label: string; missed: boolean } {
  const status = str(m.content.status) ?? "ended";
  const out = m.direction === "outbound";
  const seconds = typeof m.content.durationSec === "number" ? m.content.durationSec : null;
  const by = ((out ? m.content.placedBy : m.content.answeredBy) as { name?: string | null } | null)?.name;
  return {
    label: [
      callLabel(m.content),
      status === "ended" && seconds !== null ? minutes(seconds) : null,
      by && (status === "ended" || status === "active") ? (out ? `by ${by}` : `answered by ${by}`) : null,
    ]
      .filter(Boolean)
      .join(" · "),
    missed: ["missed", "rejected", "failed"].includes(status),
  };
}

/** 125 seconds: "2:05". */
export const minutes = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** The customer's answer to "May we call you?". */
export function callPermissionWords(m: Message): string {
  const data = (m.content.data ?? {}) as {
    is_permanent?: boolean;
    expiration_timestamp?: string | number;
    response_source?: string;
  };
  if (m.content.response !== "accept")
    return data.response_source === "automatic"
      ? "Call permission ended (4 calls in a row weren't answered)"
      : "Didn't allow calls";
  if (data.is_permanent) return "Allowed you to call them";
  const until = Number(data.expiration_timestamp ?? 0);
  return until
    ? `Allowed calls until ${new Date(until * 1000).toLocaleDateString([], { day: "numeric", month: "short" })}`
    : "Allowed calls for 7 days";
}

/** What a message WhatsApp doesn't pass on was, in words. */
export function unsupportedWords(m: Message): string {
  const errors = (m.content.errors as { code?: number }[] | undefined) ?? [];
  if (errors.some((e) => e.code === 131060)) return "They sent a message to your WhatsApp Business app";
  const names: Record<string, string> = {
    poll_creation: "a poll",
    poll_update: "a poll vote",
    gif: "a GIF",
    group_invite: "a group invite",
    pin: "a pinned message",
    keep_in_chat: "a kept message",
    product: "a product",
    hsm: "a template message",
    link_preview: "a link preview",
    list: "a list",
    view_once: "a view-once message",
    event: "an event",
    media_placeholder: "a photo or file from the phone app, from before Relay was connected",
  };
  const reason = str(m.content.reason);
  if (!reason) return "This message can't be shown here yet";
  return `They sent ${names[reason] ?? `a ${reason.replaceAll("_", " ")} message`}`;
}

/** Why nothing can be written in this chat, or null when it can. */
export function replyLock(d: ConversationDetail, now = Date.now()): string | null {
  const { conversation: c, capabilities: caps } = d;
  if (!d.canWork) return "You can read this chat but not reply. Ask a manager for access.";
  if (!caps) return "Replies on this channel aren't available yet.";
  if (d.channel.status !== "active")
    return d.channel.status === "setting_up"
      ? "This channel is still being set up on the Relay website."
      : "This channel isn't connected any more. Reconnect it on the Relay website to reply.";
  if (d.group && d.group.status !== "active")
    return `This group is ${d.group.status}. Messages can't be sent to it.`;
  if (!c.windowExpiresAt || Date.parse(c.windowExpiresAt) <= now)
    return !caps.replyWindowHours
      ? "Replies aren't open for this chat."
      : canSendTemplate(d)
        ? `The ${caps.replyWindowHours}-hour reply window has closed. Send a template; once they answer, you can write here again.`
        : `The ${caps.replyWindowHours}-hour reply window has closed. You can write here again once they do.`;
  return null;
}

/** Ready-made messages the channel approved: they can go out at any time, also after the reply window. */
export const canSendTemplate = (d: ConversationDetail) =>
  !!d.canWork &&
  d.channel.status === "active" &&
  !!d.capabilities?.templates &&
  d.capabilities.outboundTypes.includes("template");

/** What a message says in one line, for where it's quoted. */
export const quoteWords = (m: Message) =>
  plainWords(messagePreview(m.type, m.content, m.direction).text ?? kindWord(m.type));

/** The words of a message, to copy or to send on; null when there are none. */
export const wordsOf = (m: Message): string | null =>
  str(m.content.text) ??
  str(m.content.body) ??
  str(m.content.caption) ??
  str((m.content.media as { caption?: unknown } | undefined)?.caption);

const FILE_TYPES = ["image", "video", "audio", "document", "sticker"];

/** The files somebody sees with it: one on WhatsApp, any number on an email (not the pictures inside its text). */
const filesOf = (m: Message) =>
  FILE_TYPES.includes(m.type)
    ? m.attachments.slice(0, 1)
    : m.type === "email"
      ? m.attachments.filter((a) => a.fileName)
      : [];

/** The same, as far as they're here. */
export const filesIn = (m: Message) => filesOf(m).filter((a) => a.status === "stored");

/**
 * Whether it can be sent on to another chat, all of it: with a file that isn't here it would arrive without,
 * and nobody would know. A note is the team's own, so it never can.
 */
export const canForward = (m: Message) =>
  !m.pending &&
  m.type !== "note" &&
  m.type !== "call" &&
  (FILE_TYPES.includes(m.type) ? filesIn(m).length > 0 : !!wordsOf(m) || filesIn(m).length > 0) &&
  filesIn(m).length === filesOf(m).length;
