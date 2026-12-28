import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { matchText } from "./automations/wait-webhook";

/*
 * Links and addresses for "Wait for a webhook". A customer's own link names the run and the step, signed
 * with the server's key: it can't be guessed or changed, nothing is stored for it, and the same run always
 * gets the same link, so a step that runs again gives the business's system the same one.
 */

const sign = (key: string, runId: string, name: string) =>
  createHmac("sha256", key)
    .update(`automation answer link\n${runId}\n${name}`)
    .digest("base64url")
    .slice(0, 32);

export function answerLink(webUrl: string, key: string, runId: string, name: string): string {
  return `${webUrl.replace(/\/+$/, "")}/webhooks/answer/${runId}.${name}.${sign(key, runId, name)}`;
}

/** The run and step a link was made for, or null when it isn't one of ours. */
export function readAnswerLink(key: string, token: string): { runId: string; name: string } | null {
  const [, runId, name, mac] = /^([\w-]{1,80})\.([a-z][a-z0-9_]{0,39})\.([\w-]{32})$/.exec(token) ?? [];
  if (!key || !runId || !name || !mac) return null;
  const want = Buffer.from(sign(key, runId, name));
  return timingSafeEqual(want, Buffer.from(mac)) ? { runId, name } : null;
}

/** Where an answer on a customer's own link is announced. */
export const answerScope = (runId: string, name: string) => `run:${runId}:${name}`;

/** Where an answer that names its customer by a value is announced; null when the value is empty. */
export function matchScope(automationId: string, name: string, value: unknown): string | null {
  const text = matchText(value);
  if (!text) return null;
  return `match:${automationId}:${name}:${createHash("sha256").update(text).digest("hex")}`;
}
