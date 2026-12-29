import type { ChannelAdapter } from "../adapter";
import { GraphError } from "../meta/errors";
import type { BroadcastErrorAction } from "../types";
import { formatAddress, normalizeEmail, senderHeader } from "./address";
import { emailCapabilities } from "./capabilities";
import { type EmailProviderMeta, emailSender } from "./meta";
import {
  parseEmailMediaId,
  parseRawEmail,
  parseSesWebhook,
  rawEmailAttachment,
  rawLocationOf,
  SES_TAGS,
  type SesReceivedPayload,
} from "./parse";
import { composeRawEmail, type SesClient } from "./ses";

/*
 * The email channel. A channel account is one address on the inbound domain
 * (lumen-x7k2qd@in.operium.pro); the business forwards its support address to it and, once its domain
 * passes SES's DKIM check, replies go out from its own address.
 */
export function emailAdapter(ses: SesClient): ChannelAdapter & {
  prepare(payload: unknown): Promise<unknown | null>;
} {
  return {
    type: "email",
    capabilities: emailCapabilities,
    parseWebhook: parseSesWebhook,

    /** Downloads and parses a received email once, so the stored webhook holds everything to replay. */
    async prepare(payload) {
      const p = payload as SesReceivedPayload | null;
      if (p?.notificationType !== "Received" || p.parsed) return null;
      const where = rawLocationOf(p);
      if (!where) return null;
      const raw = await ses.readRaw(where);
      return { ...p, parsed: await parseRawEmail(raw) };
    },

    async connect({ externalId, providerMeta }) {
      const address = normalizeEmail(externalId);
      if (!address)
        throw new GraphError("That isn't an email address.", "permanent", 400, undefined, undefined);
      return { displayName: String(providerMeta.fromName ?? address), displayPhone: null, providerMeta };
    },

    async send(account, to, message, ourMessageId) {
      if (to.kind !== "direct" || !to.userId)
        throw new GraphError("Emails go to one person's address.", "permanent", 400, undefined, undefined);
      const address = normalizeEmail(to.userId);
      if (!address)
        throw new GraphError(
          `"${to.userId}" isn't an email address.`,
          "permanent",
          400,
          undefined,
          undefined,
        );
      const meta = account.providerMeta as Partial<EmailProviderMeta>;
      const sender = emailSender(meta, account.externalId);
      const email =
        message.type === "email"
          ? message
          : message.type === "text"
            ? { type: "email" as const, subject: "", html: "", text: message.text }
            : null;
      if (!email)
        throw new GraphError(
          `Email can't send ${message.type} messages.`,
          "permanent",
          400,
          undefined,
          undefined,
        );
      const raw = await composeRawEmail({
        from: formatAddress(sender, meta.fromName),
        to: [address],
        cc: email.cc,
        bcc: email.bcc,
        subject: email.subject,
        html: email.html || textToHtml(email.text),
        text: email.text,
        inReplyTo: email.inReplyTo,
        references: email.references,
        headers: email.headers,
        attachments: email.attachments,
        messageId: `${ourMessageId}@${account.externalId.split("@")[1] ?? "relay.invalid"}`,
      });
      const [inbox, domain] = account.externalId.split("@") as [string, string];
      const { messageId } = await ses.sendRaw({
        raw,
        // With only the address here, Gmail and Outlook showed no name, though the email itself has it.
        from: senderHeader(sender, meta.fromName),
        to: [address, ...(email.cc ?? []), ...(email.bcc ?? [])],
        tags: { [SES_TAGS.message]: ourMessageId, [SES_TAGS.inbox]: inbox, [SES_TAGS.domain]: domain },
      });
      return { externalId: messageId };
    },

    async fetchMedia(_account, mediaId, maxBytes) {
      const where = parseEmailMediaId(mediaId);
      if (!where) throw new GraphError("Not an email file.", "permanent", 400, undefined, undefined);
      const raw = await ses.readRaw(where);
      const file = await rawEmailAttachment(raw, where.index);
      if (file.bytes.length > maxBytes)
        throw new GraphError("The file is too big to keep.", "permanent", 413, undefined, undefined);
      return { bytes: file.bytes, mimeType: file.mimeType, sha256: null };
    },

    async uploadMedia() {
      // Email files travel inside the email itself; the outbox reads them from storage.
      return { providerMediaId: "inline" };
    },

    broadcastError(code, message): BroadcastErrorAction {
      const m = message ?? "";
      if (/sandbox|not verified/i.test(m))
        return { action: "stop", pauseReason: "channel_rejected", reason: m };
      if (/paused|suspended/i.test(m)) return { action: "pause", pauseReason: "channel_rejected", reason: m };
      if (code === 429 || /throttl|rate/i.test(m)) return { action: "slow", afterMs: 2_000, reason: m };
      if (code === 550) return { action: "final", reason: m || "Bounced" };
      return { action: "final", reason: m || "Not sent" };
    },
  };
}

/** A plain-text email body as simple HTML (line breaks kept, links clickable). */
export function textToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const linked = escaped.replace(/\bhttps?:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${linked.replace(/\n/g, "<br>")}</div>`;
}
