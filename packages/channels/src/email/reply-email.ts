import type { EmailAddress, EmailContent } from "../types";
import { emailDomain } from "./address";
import { htmlToText, textToHtml } from "./reply";

/*
 * A reply to a customer's email, written by the team or by the AI agent: threaded under their latest
 * email, with the inbox's signature under it. And which emails the agent may answer without a person.
 */

/** "Re: Invoice" once, never "Re: Re: Invoice". */
export function replySubject(subject: string): string {
  const s = subject.trim();
  if (!s) return "";
  return /^(re|aw|sv|antw)\s*:/i.test(s) ? s : `Re: ${s}`;
}

/** The parts of a stored email a reply needs. */
export type EmailToAnswer = Partial<Pick<EmailContent, "subject" | "messageId" | "references">>;

/** What is stored (and sent) as the reply: `message.content` of an outbound email. */
export function replyEmail(o: {
  last: EmailToAnswer | null;
  to: EmailAddress[];
  signature?: string | null;
  subject?: string;
  text?: string;
  /** The body as HTML, when it was written with formatting. */
  html?: string;
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  headers?: Record<string, string>;
}): Record<string, unknown> {
  const { last } = o;
  let html = o.html?.trim() || textToHtml(o.text?.trim() ?? "");
  let text = o.html?.trim() ? htmlToText(o.html) : (o.text?.trim() ?? "");
  const signature = o.signature?.trim();
  if (signature) {
    html += `<br><div style="color:#555;font-family:Arial,Helvetica,sans-serif;font-size:13px">${textToHtml(signature)}</div>`;
    text += `\n\n${signature}`;
  }
  return {
    type: "email",
    subject: o.subject?.trim() || replySubject(last?.subject ?? "") || "(no subject)",
    text,
    html,
    to: o.to,
    cc: o.cc ?? [],
    bcc: o.bcc ?? [],
    inReplyTo: last?.messageId ?? null,
    references: last?.messageId ? [...(last.references ?? []), last.messageId].slice(-20) : [],
    ...(o.headers ? { headers: o.headers } : {}),
  };
}

/**
 * On every email the AI agent sends by itself: other automatic systems (out-of-office, help desks,
 * another Relay inbox) see it's automatic and don't answer it (RFC 3834).
 */
export const automaticReplyHeaders = {
  "Auto-Submitted": "auto-replied",
  "X-Auto-Response-Suppress": "All",
} as const;

/** Mailboxes nobody reads: a reply would bounce, or start two systems writing to each other. */
const nobodyReads =
  /^(mailer-daemon|postmaster|bounces?|newsletters?|notifications?|alerts?|automated)([+_-]|@)|(^|[+._-])(no|do-?not|dont)[-._]?reply([+._-]|@)/i;

/**
 * What the AI agent may do with an email. "answer": it came from the person it says, so she may reply
 * herself. "draft": a person should look before anything goes out, because the sender couldn't be
 * checked or answers would go to a different address. Null: nobody is waiting for a reply.
 */
export function agentMayAnswer(email: EmailContent, answersGoTo: string): "answer" | "draft" | null {
  if (email.automatic || nobodyReads.test(email.from.address) || nobodyReads.test(answersGoTo)) return null;
  return email.senderChecked && email.from.address === answersGoTo ? "answer" : "draft";
}

const sameSite = (a: string, b: string) =>
  !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));

/**
 * Whether the From address is real, from what Amazon checked on arrival. DMARC says so outright. A
 * domain without DMARC counts when SPF passed for that same domain; SPF for some other domain only says
 * who delivered it, which a forger controls.
 */
export function senderChecked(
  verdict: { spf?: string; dmarc?: string },
  envelopeFrom: string,
  from: string,
): boolean {
  if (verdict.dmarc === "PASS") return true;
  if (verdict.dmarc === "FAIL" || verdict.spf !== "PASS") return false;
  return sameSite(emailDomain(envelopeFrom), emailDomain(from));
}
