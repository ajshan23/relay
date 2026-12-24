import { createHmac, timingSafeEqual } from "node:crypto";

/*
 * Unsubscribe links in email broadcasts: /u/<token>. The token names the contact and the email inbox and
 * is signed, so nobody can unsubscribe someone else by guessing. It never expires: an old email's link
 * has to keep working.
 */

export type UnsubscribeTarget = { contactId: string; channelAccountId: string };

const sign = (secret: string, body: string) =>
  createHmac("sha256", `unsubscribe:${secret}`).update(body).digest("base64url").slice(0, 22);

export function unsubscribeToken(secret: string, target: UnsubscribeTarget): string {
  const body = Buffer.from(`${target.contactId}.${target.channelAccountId}`).toString("base64url");
  return `${body}.${sign(secret, body)}`;
}

export function readUnsubscribeToken(secret: string, token: string): UnsubscribeTarget | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined || sig.length !== 22) return null;
  const want = Buffer.from(sign(secret, body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const [contactId, channelAccountId, more] = Buffer.from(body, "base64url").toString().split(".");
  if (!contactId || !channelAccountId || more !== undefined) return null;
  return { contactId, channelAccountId };
}

/** In place of an inbox: Relay's own tips to the people who use it (the person is a Relay user). */
const RELAY = "relay";

/** The unsubscribe link of Relay's own emails (the morning email, a reminder), for one Relay user. */
export const relayUnsubscribeToken = (secret: string, userId: string) =>
  unsubscribeToken(secret, { contactId: userId, channelAccountId: RELAY });

/** The Relay user a token names, or null when it's a business's customer's (or made up). */
export function readRelayUnsubscribeToken(secret: string, token: string): string | null {
  const t = readUnsubscribeToken(secret, token);
  return t?.channelAccountId === RELAY ? t.contactId : null;
}

/** The headers that put an "Unsubscribe" button in Gmail, Outlook and Apple Mail (RFC 8058 one-click). */
export function unsubscribeHeaders(url: string): Record<string, string> {
  return { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}
