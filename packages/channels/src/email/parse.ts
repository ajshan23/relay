import { type AddressObject, simpleParser } from "mailparser";
import type {
  ContactUnreachableEvent,
  DeliveryStatus,
  EmailAddress,
  EmailContent,
  MessageStatusEvent,
  NormalizedEvent,
} from "../types";
import { cleanMessageId, messageIdList, normalizeEmail, sesMessageIdOf } from "./address";
import { htmlToText, replyPart } from "./reply";
import { senderChecked } from "./reply-email";

/*
 * Inbound email, in two steps:
 *  1. prepare (async, worker): the SES notification only says where the raw email is (S3). The worker
 *     downloads and parses it once, and saves the result on the stored webhook (`parsed`), so a replay
 *     never needs the raw email again.
 *  2. parseSesWebhook (sync, like every adapter's parse): turns the stored notification into events.
 * Delivery news (SES event publishing: Send, Delivery, Bounce, Complaint, Open…) needs no prepare.
 */

/** Relay keeps up to this much HTML per email; the rest is cut (the raw email stays in S3). */
export const MAX_HTML_CHARS = 400_000;

/** An email parsed from its raw MIME, without file bytes (those are read again when downloaded). */
export type ParsedEmail = Omit<EmailContent, "type" | "attachments"> & {
  date: string | null;
  attachments: {
    index: number;
    fileName: string | null;
    mimeType: string | null;
    sizeBytes: number;
    contentId: string | null;
    inline: boolean;
    sha256: string | null;
  }[];
};

function addresses(value: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  const out: EmailAddress[] = [];
  for (const group of list)
    for (const a of group.value) {
      // Group syntax ("Team: a@x, b@x;") nests addresses.
      for (const item of a.group ?? [a]) {
        const address = normalizeEmail(item.address);
        if (address) out.push({ address, name: item.name?.trim() || null });
      }
    }
  return out;
}

function header(headers: Map<string, unknown>, name: string): string | null {
  const v = headers.get(name);
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "value" in v) return String((v as { value: unknown }).value);
  return null;
}

/** Out-of-office replies, bounces, mailing lists and other mail no one should answer automatically. */
function isAutomatic(headers: Map<string, unknown>, from: string | null): boolean {
  const auto = header(headers, "auto-submitted");
  if (auto && auto.toLowerCase() !== "no") return true;
  if (headers.has("x-autoreply") || headers.has("x-autorespond")) return true;
  const precedence = (header(headers, "precedence") ?? "").toLowerCase();
  if (["bulk", "junk", "list", "auto_reply"].includes(precedence)) return true;
  // mailparser gathers List-Id, List-Unsubscribe and the other List-* headers under "list".
  if (headers.has("list") || headers.has("list-id") || headers.has("list-unsubscribe")) return true;
  if (from && /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(from)) return true;
  return false;
}

export async function parseRawEmail(raw: Uint8Array | Buffer): Promise<ParsedEmail> {
  const mail = await simpleParser(Buffer.from(raw), { skipTextToHtml: true, skipImageLinks: true });
  const from = addresses(mail.from)[0] ?? { address: "unknown@unknown.invalid", name: null };
  const html = typeof mail.html === "string" && mail.html.trim() ? mail.html : null;
  const body = mail.text?.trim() || (html ? htmlToText(html) : "");
  const reply = replyPart(body);
  const headers = mail.headers as Map<string, unknown>;
  return {
    subject: (mail.subject ?? "").trim(),
    text: reply,
    fullText: reply !== body.trim() ? body.trim() : null,
    html: html ? html.slice(0, MAX_HTML_CHARS) : null,
    ...(html && html.length > MAX_HTML_CHARS ? { htmlTruncated: true } : {}),
    from,
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    replyTo: addresses(mail.replyTo),
    messageId: cleanMessageId(mail.messageId),
    inReplyTo: cleanMessageId(messageIdList(mail.inReplyTo)[0] ?? mail.inReplyTo),
    references: messageIdList(mail.references),
    automatic: isAutomatic(headers, from.address),
    date: mail.date ? mail.date.toISOString() : null,
    attachments: mail.attachments.map((a, index) => ({
      index,
      fileName: a.filename ?? null,
      mimeType: a.contentType ?? null,
      sizeBytes: a.size ?? a.content.length,
      contentId: cleanMessageId(a.contentId),
      inline: a.contentDisposition === "inline" || (!!a.contentId && a.related === true),
      sha256: null,
    })),
  };
}

/** The bytes of one file of a raw email, by its position (ParsedEmail.attachments[].index). */
export async function rawEmailAttachment(
  raw: Uint8Array | Buffer,
  index: number,
): Promise<{ bytes: Uint8Array; mimeType: string | null }> {
  const mail = await simpleParser(Buffer.from(raw), { skipTextToHtml: true, skipImageLinks: true });
  const a = mail.attachments[index];
  if (!a) throw new Error(`The email has no file number ${index + 1}.`);
  return { bytes: new Uint8Array(a.content), mimeType: a.contentType ?? null };
}

/* ---------------------------------------------------------------------------------------------- */

/** Where a received email's raw MIME is: an S3 object (or, while developing, Relay's own storage). */
export type RawEmailLocation = { bucket: string; key: string };

/** providerMediaId of an email file: "email:<bucket>/<key>#<index>". */
export function emailMediaId(where: RawEmailLocation, index: number) {
  return `email:${where.bucket}/${where.key}#${index}`;
}

export function parseEmailMediaId(id: string): (RawEmailLocation & { index: number }) | null {
  const m = /^email:([^/]+)\/(.+)#(\d+)$/.exec(id);
  return m ? { bucket: m[1] as string, key: m[2] as string, index: Number(m[3]) } : null;
}

/** An SES "Received" notification (receipt rule with an S3 action), as stored, plus `parsed` once prepared. */
export type SesReceivedPayload = {
  notificationType: "Received";
  mail: { messageId: string; timestamp: string; source: string; destination: string[] };
  receipt: {
    recipients: string[];
    spamVerdict?: { status: string };
    virusVerdict?: { status: string };
    spfVerdict?: { status: string };
    dkimVerdict?: { status: string };
    dmarcVerdict?: { status: string };
    action: { type: string; bucketName?: string; objectKey?: string };
  };
  parsed?: ParsedEmail;
};

export function rawLocationOf(payload: SesReceivedPayload): RawEmailLocation | null {
  const a = payload.receipt?.action;
  return a?.bucketName && a.objectKey ? { bucket: a.bucketName, key: a.objectKey } : null;
}

/** SES event publishing (configuration set → SNS). */
type SesEventPayload = {
  eventType: string;
  mail: {
    messageId: string;
    timestamp: string;
    destination: string[];
    tags?: Record<string, string[]>;
  };
  bounce?: {
    bounceType: string;
    bounceSubType: string;
    timestamp: string;
    bouncedRecipients: { emailAddress: string; diagnosticCode?: string; status?: string }[];
  };
  complaint?: {
    timestamp: string;
    complaintFeedbackType?: string;
    complainedRecipients: { emailAddress: string }[];
  };
  delivery?: { timestamp: string; recipients: string[] };
  open?: { timestamp: string };
  click?: { timestamp: string };
  reject?: { reason: string };
  deliveryDelay?: { timestamp: string; delayType: string };
  failure?: { errorMessage: string };
  send?: Record<string, unknown>;
};

/** Message tags Relay puts on every email it sends, so delivery news finds its channel and message. */
export const SES_TAGS = { message: "relay_message", inbox: "relay_inbox", domain: "relay_domain" } as const;

function tag(p: SesEventPayload, name: string): string | null {
  return p.mail.tags?.[name]?.[0] ?? null;
}

const at = (v: string | undefined) => (v ? new Date(v) : new Date());

export function parseSesWebhook(payload: unknown): NormalizedEvent[] {
  const p = payload as Record<string, unknown> | null;
  if (!p || typeof p !== "object") return [];
  if (p.notificationType === "Received") return received(p as unknown as SesReceivedPayload);
  if (typeof p.eventType === "string") return sesEvent(p as unknown as SesEventPayload);
  return [];
}

function received(p: SesReceivedPayload): NormalizedEvent[] {
  const parsed = p.parsed;
  if (!parsed) return []; // Not prepared (no raw email): kept for replay.
  // Spam and viruses are dropped; failed sender checks alone are not enough (forwarding breaks SPF).
  if (p.receipt.virusVerdict?.status === "FAIL" || p.receipt.spamVerdict?.status === "FAIL") return [];
  const where = rawLocationOf(p);
  const content: EmailContent = {
    type: "email",
    subject: parsed.subject,
    text: parsed.text,
    fullText: parsed.fullText,
    html: parsed.html,
    ...(parsed.htmlTruncated ? { htmlTruncated: true } : {}),
    from: parsed.from,
    to: parsed.to,
    cc: parsed.cc,
    replyTo: parsed.replyTo,
    messageId: parsed.messageId,
    inReplyTo: parsed.inReplyTo,
    references: parsed.references,
    automatic: parsed.automatic,
    senderChecked: senderChecked(
      { spf: p.receipt.spfVerdict?.status, dmarc: p.receipt.dmarcVerdict?.status },
      p.mail.source,
      parsed.from.address,
    ),
    attachments: where
      ? parsed.attachments.map((a) => ({
          providerMediaId: emailMediaId(where, a.index),
          mimeType: a.mimeType,
          sha256: a.sha256,
          fileName: a.fileName,
          caption: null,
          contentId: a.contentId,
          inline: a.inline,
          sizeBytes: a.sizeBytes,
        }))
      : [],
  };
  // Replies go to the Reply-To address when the email has one.
  const sender = parsed.replyTo[0] ?? parsed.from;
  const sentAt = parsed.date ? new Date(parsed.date) : at(p.mail.timestamp);
  // One email can reach several Relay inboxes (cc'd to two branches): one message each.
  const recipients = [...new Set(p.receipt.recipients.map((r) => normalizeEmail(r)).filter(Boolean))];
  return recipients.map((inbox) => ({
    channel: "email" as const,
    accountExternalId: inbox as string,
    kind: "message.received" as const,
    // SES's own id is unique per delivery; the Message-ID can repeat (a resend).
    externalId: parsed.messageId ?? p.mail.messageId,
    sentAt: Number.isNaN(sentAt.getTime()) ? at(p.mail.timestamp) : sentAt,
    from: {
      externalId: sender.address,
      scope: "email",
      phone: null,
      username: sender.address,
      profileName: (sender.name ?? parsed.from.name) || null,
    },
    conversation: { kind: "direct" as const },
    content,
    context: {
      replyToExternalId: sesMessageIdOf(parsed.inReplyTo),
      forwarded: false,
      frequentlyForwarded: false,
      referredProduct: null,
      adReferral: null,
    },
    errors: [],
  }));
}

function sesEvent(p: SesEventPayload): NormalizedEvent[] {
  const inbox = tag(p, SES_TAGS.inbox);
  const domain = tag(p, SES_TAGS.domain);
  if (!inbox || !domain) return []; // Not sent by a Relay email channel (product emails, tests).
  const accountExternalId = `${inbox}@${domain}`;
  const ourMessageId = tag(p, SES_TAGS.message);
  const base = {
    channel: "email" as const,
    accountExternalId,
    externalId: p.mail.messageId,
    ourMessageId,
    pricing: null,
  };
  const to = normalizeEmail(p.mail.destination[0]);
  const events: NormalizedEvent[] = [];
  const status = (s: DeliveryStatus, when: string | undefined, errors: MessageStatusEvent["errors"] = []) =>
    events.push({
      ...base,
      kind: "message.status",
      status: s,
      at: at(when),
      recipient: { kind: "direct", externalId: to },
      errors,
    });
  const unreachable = (
    address: string,
    reason: ContactUnreachableEvent["reason"],
    detail: string | null,
    when?: string,
  ) => {
    const a = normalizeEmail(address);
    if (a)
      events.push({
        channel: "email",
        accountExternalId,
        kind: "contact.unreachable",
        externalId: a,
        reason,
        detail,
        at: at(when),
      });
  };

  switch (p.eventType) {
    case "Send":
      status("sent", p.mail.timestamp);
      break;
    case "Delivery":
      status("delivered", p.delivery?.timestamp);
      break;
    case "Open":
      status("read", p.open?.timestamp);
      break;
    case "Click":
      status("read", p.click?.timestamp);
      break;
    case "Bounce": {
      const b = p.bounce;
      const permanent = b?.bounceType === "Permanent";
      const why = b?.bouncedRecipients[0]?.diagnosticCode ?? b?.bounceSubType ?? "Bounced";
      // A soft bounce (mailbox full, out of office) may still arrive later: it is not a failure yet.
      if (permanent) {
        status("failed", b?.timestamp, [
          { code: 550, title: "Bounced", message: bounceMessage(b?.bounceSubType), details: why },
        ]);
        for (const r of b?.bouncedRecipients ?? []) unreachable(r.emailAddress, "bounced", why, b?.timestamp);
      }
      break;
    }
    case "Complaint":
      for (const r of p.complaint?.complainedRecipients ?? [])
        unreachable(
          r.emailAddress,
          "complained",
          p.complaint?.complaintFeedbackType ?? null,
          p.complaint?.timestamp,
        );
      break;
    case "Reject":
      status("failed", p.mail.timestamp, [
        {
          code: 554,
          title: "Rejected",
          message: "Amazon SES refused to send this email.",
          details: p.reject?.reason ?? null,
        },
      ]);
      break;
    case "Rendering Failure":
      status("failed", p.mail.timestamp, [
        {
          code: 554,
          title: "Not sent",
          message: "The email couldn't be built.",
          details: p.failure?.errorMessage ?? null,
        },
      ]);
      break;
  }
  return events;
}

function bounceMessage(subType: string | undefined): string {
  switch (subType) {
    case "NoEmail":
      return "This email address doesn't exist.";
    case "Suppressed":
    case "OnAccountSuppressionList":
      return "This address bounced before, so the email wasn't sent.";
    case "MailboxFull":
      return "The person's mailbox is full.";
    default:
      return "The email bounced: the address can't receive email.";
  }
}
