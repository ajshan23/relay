import {
  readWebchatInboundId,
  type WebchatEvent,
  type WebchatPayload,
  webchatInboundId,
  webchatOutboundId,
} from "@relay/core/webchat";
import type { ChannelAdapter } from "../adapter";
import { GraphError } from "../meta/errors";
import type { MessageContent, NormalizedEvent, OutboundMessage } from "../types";
import { webchatCapabilities } from "./capabilities";

/*
 * Website chat. There is no provider: a visitor's message comes in through our own API (which stores it
 * like a webhook), and "sending" is telling the visitor's open windows to load what's new. A visitor who
 * has left finds it the next time they open the chat.
 */

export type WebchatConfig = {
  /** Tells a visitor's open windows something happened. Without it (the API) nothing is told. */
  tell?: (visitorId: string, event: WebchatEvent) => Promise<unknown>;
};

const refuse = (message: string) => new GraphError(message, "permanent", 400, undefined, undefined);

/** What the chat window can show. */
const shows = (m: OutboundMessage) =>
  ["text", "image", "video", "audio", "document", "location"].includes(m.type) ||
  (m.type === "interactive" && ["buttons", "list", "carousel", "cta_url"].includes(m.kind));

export function webchatAdapter(config: WebchatConfig = {}): ChannelAdapter {
  return {
    type: "webchat",
    capabilities: webchatCapabilities,
    parseWebhook: parseWebchat,

    async connect({ externalId, providerMeta }) {
      return { displayName: externalId, displayPhone: null, providerMeta };
    },

    async send(_account, to, message, ourMessageId) {
      if (to.kind !== "direct" || !to.userId) throw refuse("A website chat goes to one visitor.");
      if (!shows(message)) throw refuse("The website chat can't show this kind of message.");
      // Best effort: the message is saved, and the window loads it when it reconnects or opens.
      await config.tell?.(to.userId, { type: "message" }).catch(() => undefined);
      return { externalId: webchatOutboundId(ourMessageId) };
    },

    async markRead(_account, externalId, opts) {
      const visitorId = readWebchatInboundId(externalId)?.visitorId;
      if (visitorId) await config.tell?.(visitorId, { type: opts?.typing ? "typing" : "read" });
    },

    async fetchMedia() {
      // A visitor's file is in our storage before its message is.
      throw refuse("This file is no longer stored.");
    },

    async uploadMedia() {
      return { providerMediaId: "stored" };
    },
  };
}

function parseWebchat(payload: unknown): NormalizedEvent[] {
  const p = payload as Partial<WebchatPayload> | null;
  if (p?.object !== "webchat" || !p.account || !p.visitor || !p.message) return [];
  const m = p.message;
  let content: MessageContent;
  if (m.type === "tap")
    content = {
      type: "interactive",
      kind: m.list ? "list_reply" : "button_reply",
      id: m.option.id,
      title: m.option.title,
      description: m.option.description ?? null,
    };
  else if (m.type === "text") content = { type: "text", text: m.text };
  else
    content = {
      type: m.type,
      media: {
        providerMediaId: `stored:${m.file.id}`,
        mimeType: m.file.mimeType,
        sha256: m.file.sha256,
        fileName: m.file.name,
        caption: m.caption,
      },
    };
  return [
    {
      kind: "message.received",
      channel: "webchat",
      accountExternalId: p.account,
      externalId: webchatInboundId(p.visitor.id, m.id),
      sentAt: new Date(m.at),
      from: {
        externalId: p.visitor.id,
        scope: p.account,
        // What they typed isn't proof: a phone number here would lead to someone else's contact.
        phone: null,
        // Tells nameless visitors apart in the inbox.
        username: `Visitor ${p.visitor.id.slice(-4).toUpperCase()}`,
        profileName: p.visitor.name,
        typed: { email: p.visitor.email, phone: p.visitor.phone },
      },
      conversation: { kind: "direct" },
      content,
      context: {
        replyToExternalId: m.type === "tap" ? m.replyTo : null,
        forwarded: false,
        frequentlyForwarded: false,
        referredProduct: null,
        adReferral: null,
        page: p.page ?? null,
      },
      errors: [],
    },
  ];
}
