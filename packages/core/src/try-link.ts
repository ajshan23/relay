import { createHmac, timingSafeEqual } from "node:crypto";
import { tryChars } from "./learn";

/*
 * Links to try an agent on a phone: /try#<secret>. The secret names the link's row and is signed with the
 * server's key, so it can't be guessed and nothing in the database is enough to make one. It sits after
 * the "#", which browsers keep to themselves: it never reaches a server log or another site.
 */

export const tryLinkDays = 7;

/** How much one can be used. Each answered message costs us a fraction of a cent, so these are caps on misuse. */
export const tryLimits = {
  /** One visitor (by address): bursts, and a day. */
  visitorMinute: 10,
  visitorDay: 80,
  /** One link, everyone together. */
  linkDay: 250,
  /** One business: every link and the team's own Try. */
  businessDay: 600,
  /** Longest message, and how much of the chat is sent along. */
  chars: tryChars,
  messages: 30,
} as const;

const sign = (secret: string, id: string) =>
  createHmac("sha256", `try-link:${secret}`).update(id).digest("base64url").slice(0, 32);

export function tryLinkSecret(key: string, linkId: string): string {
  return `${linkId.replace(/^tl_/, "")}.${sign(key, linkId)}`;
}

/** The link's id, or null when this isn't a secret we made. */
export function readTryLinkSecret(key: string, secret: string): string | null {
  const m = /^([0-9a-z]{20,40})\.([\w-]{32})$/.exec(secret);
  if (!m) return null;
  const id = `tl_${m[1]}`;
  const want = Buffer.from(sign(key, id));
  const got = Buffer.from(m[2] as string);
  return want.length === got.length && timingSafeEqual(want, got) ? id : null;
}
