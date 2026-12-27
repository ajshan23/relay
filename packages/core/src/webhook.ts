import { readAnswerPart } from "./automations/api-call";
import type { Trigger, WebhookTrigger } from "./automations/definition";
import { readPhone } from "./phone";

/*
 * What another system sends to an automation's link: reading it, who it's about, and the values the
 * automation uses as {{webhook.<name>}}. Used by the API (receiving), the worker (starting the run) and
 * the editor (showing what was understood), so all three read a request the same way.
 */

/** Deepest nesting kept; real systems stay far below, and the database has a limit of its own. */
const MAX_DEPTH = 40;

/** A request's data as an object or a list, or null when it can't be read as either. */
export function readWebhookBody(contentType: string | null | undefined, body: string): unknown {
  const text = body.trim();
  if (!text) return null;
  try {
    // By what it looks like, not only by its label: many systems send JSON as text/plain.
    if (/^[{[]/.test(text)) return tidy(JSON.parse(text));
    if (/json/i.test(contentType ?? "") || !text.includes("=")) return null;
    return readFormFields(new URLSearchParams(text));
  } catch {
    return null;
  }
}

/** Form fields as an object: "customer[phone]" and "customer.phone" both become customer → phone. */
export function readFormFields(fields: Iterable<[string, string]>): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  let any = false;
  for (const [key, value] of fields) {
    const keys = key
      .split(/[[\].]+/)
      .filter(Boolean)
      .slice(0, MAX_DEPTH);
    if (!keys.length || keys.some((k) => k === "__proto__")) continue;
    any = true;
    let at = out;
    for (const k of keys.slice(0, -1)) {
      const next = Object.hasOwn(at, k) ? at[k] : undefined;
      if (next === null || typeof next !== "object") at[k] = {};
      at = at[k] as Record<string, unknown>;
    }
    const last = keys.at(-1) as string;
    const old = Object.hasOwn(at, last) ? at[last] : undefined;
    // Ticked boxes arrive as the same name several times.
    at[last] = old === undefined || typeof old === "object" ? clean(value) : `${old}, ${clean(value)}`;
  }
  return any ? out : null;
}

/** Characters Postgres can't keep in JSON. */
const clean = (s: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the character to take out
  (s as string & { toWellFormed(): string }).toWellFormed().replace(/\u0000/g, "");

function tidy(v: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new Error("nested too deep");
  if (typeof v === "string") return clean(v);
  if (Array.isArray(v)) return v.map((x) => tidy(x, depth + 1));
  if (v && typeof v === "object")
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), tidy(x, depth + 1)]));
  return v;
}

/** Who a request is about: their number, or why it can't be used. */
export function webhookPerson(
  t: Pick<WebhookTrigger, "phonePath" | "country" | "namePath">,
  data: unknown,
): { phone: string; name: string | null } | { phone: null; reason: "no_phone" | "bad_phone" } {
  const raw = t.phonePath ? readAnswerPart(data, t.phonePath) : null;
  if (raw === null || !String(raw).trim()) return { phone: null, reason: "no_phone" };
  const phone = readPhone(raw, t.country);
  if (!phone) return { phone: null, reason: "bad_phone" };
  const name = t.namePath ? String(readAnswerPart(data, t.namePath) ?? "").trim() : "";
  return { phone, name: name.slice(0, 120) || null };
}

/** The values kept for the run: {{webhook.<name>}}. */
export function webhookValues(
  t: Pick<WebhookTrigger, "pick">,
  data: unknown,
): Record<string, string | number | null> {
  return Object.fromEntries(t.pick.filter((p) => p.name).map((p) => [p.name, readAnswerPart(data, p.path)]));
}

export const isWebhookTrigger = (t: Trigger): t is WebhookTrigger => t.type === "webhook";
