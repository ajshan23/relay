import { z } from "zod";
import { httpMethods } from "../agent-tools";
import { fillJson, insideJsonString } from "../json-template";
import type { UtilityValue } from "./utilities";
import { lookupRaw, lookupText, resolveText, type VariableScope, variablePattern } from "./variables";

/*
 * "Call an API": one request to the business's own system, with {{values}} filled in, and the parts of
 * the answer later steps use. Shared by the editor (form, checks), the API (Test) and the worker, so it
 * holds no Node-only code; the call itself is in ../http-call.
 */

export const apiCallLimits = {
  /** Parts of the answer one step can save. */
  picks: 20,
  /** Longest saved part; a run's history keeps them. */
  valueChars: 2_000,
  /** List entries joined into one value. */
  listItems: 50,
  /** Per business and minute. */
  callsPerMinute: 300,
  testsPerMinute: 30,
  /** Saved keys per branch. */
  keys: 50,
} as const;

/** Every call saves these next to what was picked. */
export const apiCallParts = ["http_status", "error"] as const;
const reserved = new Set<string>(["text", ...apiCallParts]);

export const pickName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, "Name what you save with lowercase letters, digits and _")
  .refine((n) => !reserved.has(n), "Choose another name: text, http_status and error are taken");

const pair = z.object({
  key: z.string().trim().max(200),
  value: z.string().max(4000),
});
const saveAs = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, "Use lowercase letters, digits and _ (start with a letter)");

export const callApiSchema = z.object({
  method: z.enum(httpMethods),
  url: z
    .string()
    .trim()
    .max(4000)
    .refine((u) => /^https?:\/\/\S/i.test(u), "Add the address, starting with https://")
    .refine(
      (u) => !!apiOrigin(u) || !/^https?:\/\/\S/i.test(u),
      "The website in the address has to be written out: only the part after it can hold {{values}}",
    ),
  query: z.array(pair).max(30).default([]),
  headers: z.array(pair).max(30).default([]),
  bodyType: z.enum(["none", "json", "form"]).default("none"),
  /** JSON with {{values}}. */
  body: z.string().max(20_000).default(""),
  form: z.array(pair).max(50).default([]),
  /** A saved key (saved_api_key), sent only to the website it was saved for. Empty: none. */
  keyId: z.string().max(60).default(""),
  saveAs,
  /** The parts of the answer to keep: {{values.<saveAs>.<name>}}. */
  pick: z
    .array(z.object({ name: pickName, path: z.string().trim().min(1, "Say where the value is").max(300) }))
    .max(apiCallLimits.picks, `At most ${apiCallLimits.picks} values`)
    .default([]),
});
export type CallApiConfig = z.infer<typeof callApiSchema>;

/** scheme + host of an address, before its path; null when it isn't one or the host holds a {{value}}. */
export function apiOrigin(url: string | null | undefined): string | null {
  const m = /^(https?:\/\/[^/?#\s]+)/i.exec((url ?? "").trim());
  if (!m?.[1] || /[{}@]/.test(m[1])) return null;
  try {
    return new URL(m[1]).origin;
  } catch {
    return null;
  }
}

/** Every text of the step that can hold {{values}}. */
export const apiCallTexts = (c: CallApiConfig): string[] => [
  c.url,
  ...c.query.map((q) => q.value),
  ...c.headers.map((h) => h.value),
  ...(c.method === "GET" || c.bodyType === "none"
    ? []
    : c.bodyType === "json"
      ? [c.body]
      : c.form.map((f) => f.value)),
];

const looksLikeJson = /^(-?(0|[1-9]\d{0,14})(\.\d{1,10})?|true|false)$/;

/** A JSON body with its values: escaped in quotes; without quotes a number, true/false, text or null. */
export function fillJsonBody(body: string, scope: VariableScope): string {
  return fillJson(body, variablePattern, (m, inString) => {
    const path = m[1] ?? "";
    const text = lookupText(scope, path).trim() ? lookupText(scope, path) : (m[2]?.trim() ?? "");
    if (inString) return insideJsonString(text);
    const raw = lookupRaw(scope, path);
    if (typeof raw === "number" || typeof raw === "boolean") return JSON.stringify(raw);
    if (!text) return "null";
    return looksLikeJson.test(text.trim()) ? text.trim() : JSON.stringify(text);
  });
}

/** Whether the body is JSON once values are in, tried with made-up ones. */
export function jsonBodyProblem(body: string): string | null {
  if (!body.trim()) return "Write the JSON body, or choose “None”.";
  try {
    JSON.parse(fillJson(body, variablePattern, (_m, inString) => (inString ? "x" : "1")));
    return null;
  } catch {
    return "The body isn't valid JSON. Check the quotes and commas.";
  }
}

export type ApiRequest = { method: string; url: string; headers: Record<string, string>; body?: string };

/** The request the step sends, with every value filled in. Throws when the body isn't JSON. */
export function buildApiRequest(c: CallApiConfig, scope: VariableScope): ApiRequest {
  const url = new URL(resolveText(c.url, scope, encodeURIComponent));
  const filled = (v: string) => resolveText(v, scope);
  for (const q of c.query)
    if (q.key && filled(q.value) !== "") url.searchParams.append(q.key, filled(q.value));
  const headers: Record<string, string> = {
    accept: "application/json, text/plain;q=0.9",
    "user-agent": "Relay",
  };
  for (const h of c.headers)
    if (h.key) headers[h.key.toLowerCase()] = filled(h.value).replace(/[\r\n]+/g, " ");
  let body: string | undefined;
  if (c.method !== "GET" && c.bodyType === "json") {
    try {
      body = JSON.stringify(JSON.parse(fillJsonBody(c.body, scope)));
    } catch {
      throw new Error("The body isn't valid JSON once the values are filled in.");
    }
    headers["content-type"] = "application/json";
  } else if (c.method !== "GET" && c.bodyType === "form") {
    body = new URLSearchParams(
      c.form.filter((f) => f.key).map((f): [string, string] => [f.key, filled(f.value)]),
    ).toString();
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  return { method: c.method, url: url.toString(), headers, ...(body !== undefined ? { body } : {}) };
}

/**
 * A part of an answer by path: "order.status", "items[0].name", or "items[].name" for every entry,
 * joined with commas. "$" is the whole answer. Null when it isn't there.
 */
export function readAnswerPart(data: unknown, path: string): string | number | null {
  const keys = path.replace(/^\$\.?/, "").match(/\[\d*\]|[^.[\]]+/g) ?? [];
  let found: unknown[] = [data];
  let many = false;
  for (const k of keys) {
    if (k === "[]") {
      many = true;
      found = found.flatMap((v) => (Array.isArray(v) ? v.slice(0, apiCallLimits.listItems) : []));
      continue;
    }
    const index = /^\[(\d+)\]$/.exec(k)?.[1];
    found = found.map((v) =>
      v === null || typeof v !== "object"
        ? undefined
        : index !== undefined
          ? Array.isArray(v)
            ? v[Number(index)]
            : undefined
          : Object.hasOwn(v, k)
            ? (v as Record<string, unknown>)[k]
            : undefined,
    );
  }
  const cut = (s: string) => s.slice(0, apiCallLimits.valueChars);
  const text = (v: unknown) => (typeof v === "object" ? JSON.stringify(v) : String(v));
  const there = found.filter((v) => v !== undefined && v !== null);
  if (!there.length) return null;
  if (many) return cut(there.map(text).join(", "));
  const one = there[0];
  return typeof one === "number" ? one : cut(text(one));
}

/** What the step saves: the picked parts, the status, and `text` (what {{values.<name>}} alone reads). */
export function apiCallValue(
  c: Pick<CallApiConfig, "pick">,
  r: { status: number | null; data?: unknown; error?: string },
): UtilityValue {
  const parts: Record<string, string | number | null> = {};
  for (const p of c.pick) parts[p.name] = r.error === undefined ? readAnswerPart(r.data, p.path) : null;
  const first = c.pick[0] ? parts[c.pick[0].name] : null;
  return {
    ...parts,
    text: first === null || first === undefined ? "" : String(first),
    http_status: r.status,
    error: r.error?.slice(0, 500) ?? "",
  };
}

/** A name for a ticked part: "order.status" → status, "items[].name" → items_name when name is taken. */
export function pickNameFor(path: string, taken: ReadonlySet<string>): string {
  const words = path
    .toLowerCase()
    .split(/[.[\]]+/)
    .map((w) => w.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""))
    .filter(Boolean);
  const ok = (n: string) => pickName.safeParse(n).success && !taken.has(n);
  for (let take = 1; take <= words.length; take++) {
    const n = words.slice(-take).join("_").slice(0, 40);
    if (ok(n)) return n;
  }
  const base = `value_${words.join("_")}`.slice(0, 36).replace(/_+$/, "");
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base}${i}`;
    if (ok(n)) return n;
  }
}

/** A saved key, as the editor sees it (never the key itself). */
export type SavedApiKey = { id: string; name: string; origin: string; header: string; hint: string };
