import { unsubscribeHeaders, unsubscribeToken } from "@relay/core/unsubscribe";
import { htmlToText } from "./reply";

/*
 * One email of an email broadcast: the person's name filled in, an unsubscribe link at the foot and the
 * List-Unsubscribe headers (Gmail, Outlook and Apple Mail show their own Unsubscribe button for them).
 * Used by the broadcast engine and by test sends.
 */

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch,
  );

/** {{name}}, {{first_name}} and {{email}}, with a fallback after a bar: {{first_name|there}}. */
export function fillEmail(
  text: string,
  contact: { name: string | null; email: string | null },
  html: boolean,
): string {
  const name = contact.name?.trim() || "";
  const values: Record<string, string> = {
    name,
    first_name: name.split(/\s+/)[0] ?? "",
    email: contact.email?.trim() ?? "",
  };
  return text.replace(/\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/gi, (whole, key: string, fallback?: string) => {
    const k = key.toLowerCase();
    if (!(k in values)) return whole;
    const v = values[k] || fallback?.trim() || "";
    return html ? escapeHtml(v) : v;
  });
}

export function unsubscribeFooter(sender: string, url: string): string {
  return `<div style="margin-top:32px;padding-top:12px;border-top:1px solid #e5e7eb;color:#6b7280;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:1.5">You're getting this email from ${escapeHtml(sender)}. <a href="${escapeHtml(url)}" style="color:#6b7280">Unsubscribe</a></div>`;
}

export type BroadcastEmailInput = {
  subject: string;
  html: string;
  contact: { id: string; name: string | null; email: string | null };
  address: string;
  channelAccountId: string;
  /** The name on the inbox ("Lumen Clinics Support"). */
  sender: string;
  broadcastName: string;
  /** The web app's address (unsubscribe links point there) and the key that signs them. */
  webUrl: string;
  secret: string;
  test?: boolean;
};

/** The message content (type "email") of one broadcast email. */
export function broadcastEmailContent(input: BroadcastEmailInput): Record<string, unknown> {
  const url = `${input.webUrl.replace(/\/$/, "")}/u/${unsubscribeToken(input.secret, {
    contactId: input.contact.id,
    channelAccountId: input.channelAccountId,
  })}`;
  const html = `${fillEmail(input.html, input.contact, true)}${unsubscribeFooter(input.sender, url)}`;
  const subject = fillEmail(input.subject, input.contact, false);
  return {
    type: "email",
    subject: input.test ? `[Test] ${subject}` : subject,
    html,
    text: htmlToText(html),
    to: [{ address: input.address, name: input.contact.name ?? null }],
    cc: [],
    bcc: [],
    inReplyTo: null,
    references: [],
    headers: unsubscribeHeaders(url),
    broadcastName: input.broadcastName,
    ...(input.test ? { test: true } : {}),
  };
}
