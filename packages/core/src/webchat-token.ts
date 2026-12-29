import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/*
 * Who a website visitor is: a random id signed with the server's key, for one website chat. Their browser
 * keeps it, and it's the only way back into that chat. A name, email or phone number they type proves
 * nothing, so it never leads to anyone's chat, bookings or contact.
 */

const sign = (secret: string, key: string, visitorId: string) =>
  createHmac("sha256", `webchat:${secret}`).update(`${key}.${visitorId}`).digest("base64url").slice(0, 32);

/** The public part of a website chat's code on the page. */
export const newWebchatKey = () => `web_${randomBytes(15).toString("base64url")}`;
export const webchatKeyPattern = /^web_[\w-]{20}$/;

export function newWebchatVisitor(secret: string, key: string): { visitorId: string; token: string } {
  const visitorId = `v${randomBytes(13).toString("hex")}`;
  return { visitorId, token: `${visitorId}.${sign(secret, key, visitorId)}` };
}

/** The visitor, or null when this isn't a token we made for this website chat. */
export function readWebchatToken(secret: string, key: string, token: string): string | null {
  const m = /^(v[0-9a-z]{26})\.([\w-]{32})$/.exec(token);
  if (!m) return null;
  const visitorId = m[1] as string;
  const want = Buffer.from(sign(secret, key, visitorId));
  const got = Buffer.from(m[2] as string);
  return want.length === got.length && timingSafeEqual(want, got) ? visitorId : null;
}

/** A value only this server could have made, for an hour, tied to what it's for. */
export function seal(secret: string, purpose: string, value: unknown): string {
  const body = Buffer.from(JSON.stringify([value, Date.now() + 3_600_000])).toString("base64url");
  return `${body}.${stamp(secret, purpose, body).toString("base64url")}`;
}

export function unseal<T>(secret: string, purpose: string, token: string): T | null {
  const [body = "", sig = ""] = token.split(".");
  const want = stamp(secret, purpose, body);
  const got = Buffer.from(sig, "base64url");
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const [value, until] = JSON.parse(Buffer.from(body, "base64url").toString()) as [T, number];
  return until > Date.now() ? value : null;
}

const stamp = (secret: string, purpose: string, body: string) =>
  createHmac("sha256", `webchat-seal:${secret}`).update(`${purpose}\n${body}`).digest();
