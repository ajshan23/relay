import { randomBytes } from "node:crypto";

/*
 * Email addresses as Relay keeps them: lower case, no display name, no angle brackets.
 */

const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

export function normalizeEmail(value: string | null | undefined): string | null {
  const v = (value ?? "").trim().replace(/^<|>$/g, "").toLowerCase();
  return EMAIL.test(v) ? v : null;
}

export function isEmail(value: string | null | undefined): boolean {
  return normalizeEmail(value) !== null;
}

export function emailDomain(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

/** A Message-ID header value without angle brackets or spaces. */
export function cleanMessageId(value: string | null | undefined): string | null {
  const v = (value ?? "").trim().replace(/^<|>$/g, "").trim();
  return v || null;
}

/** All message ids in a References / In-Reply-To header. */
export function messageIdList(value: string | string[] | null | undefined): string[] {
  const raw = Array.isArray(value) ? value.join(" ") : (value ?? "");
  return [...raw.matchAll(/<([^<>\s]+)>/g)].map((m) => m[1] as string);
}

/**
 * SES replaces the Message-ID of what we send with "<sesMessageId@region.amazonses.com>" and tells us the
 * SES id. A reply's In-Reply-To then points at that, so we keep only the SES id to match our message.
 */
export function sesMessageIdOf(messageId: string | null): string | null {
  if (!messageId) return null;
  const at = messageId.lastIndexOf("@");
  if (at > 0 && /(^|\.)amazonses\.com$/i.test(messageId.slice(at + 1))) return messageId.slice(0, at);
  return messageId;
}

/** The part before "@" of a channel's own address: the branch name and a random tail, e.g. "lumen-x7k2qd". */
export function inboundLocalPart(label: string): string {
  const base =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "inbox";
  const tail = randomBytes(4)
    .toString("base64url")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 6);
  return `${base}-${tail.padEnd(6, "x")}`;
}

/** "Asha <asha@x.com>" with the name quoted when it needs to be. */
export function formatAddress(address: string, name?: string | null): string {
  const n = (name ?? "").replace(/[\r\n"]/g, "").trim();
  return n ? `"${n}" <${address}>` : address;
}

/**
 * formatAddress for Amazon's sender field, which takes only plain letters: a name in Arabic or with
 * accents goes as encoded words (RFC 2047), each short enough for mail programs.
 */
export function senderHeader(address: string, name?: string | null): string {
  const n = (name ?? "").replace(/[\r\n"\\]/g, "").trim();
  if (!/[^\x20-\x7e]/.test(n)) return formatAddress(address, n);
  const words: string[] = [];
  let part = "";
  for (const ch of n) {
    if (Buffer.byteLength(part + ch) > 45) {
      words.push(part);
      part = "";
    }
    part += ch;
  }
  words.push(part);
  const header = `${words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join(" ")} <${address}>`;
  // Amazon states no limit. An email without the name is better than one it might refuse.
  return header.length <= 320 ? header : address;
}
