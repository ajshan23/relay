import { assertPublicUrl, type NetOptions, publicFetch, readCapped } from "./net";

/*
 * One request to a business's own system (the AI agent's API tools, the "Call an API" step): only public
 * addresses, a time limit and a size cap. Failures come back as errors in plain words ("Their system
 * answered 404: order not found"). A key never follows a redirect to another website.
 */

export const httpCallLimits = {
  timeoutMs: 10_000,
  /** Bigger answers from their system are refused. */
  maxResponseBytes: 1024 * 1024,
  redirects: 5,
} as const;

export type HttpCallOptions = NetOptions & {
  /** Tests pass a fake; the default only connects to public addresses. */
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/**
 * refused: not allowed, nothing was sent. unclear: no answer came, so it may or may not have arrived.
 * answer: their system answered, with an error or something unusable.
 */
export type HttpCallFailure = "refused" | "unclear" | "answer";

/** A failed call, with what the log shows. */
export class HttpCallError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number | null,
    readonly ms: number,
    readonly failure: HttpCallFailure = "answer",
  ) {
    super(message);
  }
}

export type HttpCall = {
  method: string;
  url: string;
  headers: Record<string, string>;
  /** The body as sent (JSON text, a form). */
  body?: string;
};

/** The key sent with a call: kept apart from the headers so it can be dropped and hidden. */
export type HttpCallKey = { header: string; value: string };

/** Headers that say nothing private, so they may follow a redirect to another website. */
const harmless = new Set(["accept", "content-type", "user-agent"]);

/** Sends the call and reads the answer: JSON when it is JSON, else text. Throws HttpCallError. */
export async function sendHttpCall(
  call: HttpCall,
  key: HttpCallKey | null,
  opts: HttpCallOptions = {},
): Promise<{ status: number; ms: number; data: unknown }> {
  const started = Date.now();
  const took = () => Date.now() - started;
  const send = opts.fetch ?? publicFetch(opts);
  const signal = AbortSignal.timeout(opts.timeoutMs ?? httpCallLimits.timeoutMs);
  const hidden = (text: string) => (key ? text.split(key.value).join("••••") : text);
  const lost = (err: unknown) => {
    const timedOut = err instanceof Error && /abort|timeout/i.test(`${err.name} ${err.message}`);
    return new HttpCallError(
      timedOut
        ? "Their system took too long to answer."
        : hidden(
            `Couldn't reach their system (${err instanceof Error ? (err.cause as Error)?.message || err.message : String(err)}).`,
          ),
      null,
      took(),
      "unclear",
    );
  };

  let { method, url, body } = call;
  let headers = { ...call.headers, ...(key ? { [key.header]: key.value } : {}) };
  let res: Response;
  for (let hop = 0; ; hop++) {
    await assertPublicUrl(url, opts).catch((err: Error) => {
      throw new HttpCallError(err.message, null, hop ? took() : 0, hop ? "answer" : "refused");
    });
    try {
      res = await send(url, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        redirect: "manual",
        signal,
      });
    } catch (err) {
      throw lost(err);
    }
    const to = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
    if (!to) break;
    await res.body?.cancel().catch(() => {});
    if (hop >= httpCallLimits.redirects)
      throw new HttpCallError("Their system keeps sending us to another address.", res.status, took());
    const next = new URL(to, url);
    const elsewhere = next.origin !== new URL(url).origin;
    const reads = method === "GET" || method === "HEAD";
    if (res.status >= 307 && !reads && elsewhere)
      throw new HttpCallError(
        `Their system sent us to another website (${next.host}). Use that address instead.`,
        res.status,
        took(),
      );
    // As browsers do: a form that answers "see over there" is followed by reading that page.
    if (!reads && res.status < 307) {
      method = "GET";
      body = undefined;
    }
    if (elsewhere)
      headers = Object.fromEntries(Object.entries(headers).filter(([k]) => harmless.has(k.toLowerCase())));
    url = next.toString();
  }

  let text: string;
  try {
    text = await readCapped(res, httpCallLimits.maxResponseBytes);
  } catch (err) {
    const e = err as Error;
    if (/abort|timeout/i.test(`${e.name} ${e.message}`)) throw lost(e);
    throw new HttpCallError(e.message, res.status, took());
  }
  if (!res.ok)
    throw new HttpCallError(
      `Their system answered ${res.status}${text.trim() ? `: ${hidden(text.trim().slice(0, 300))}` : "."}`,
      res.status,
      took(),
    );
  return { status: res.status, ms: took(), data: parseAnswer(text) };
}

/** An answer as JSON when it is JSON, else its text; null when empty. */
export function parseAnswer(text: string): unknown {
  const t = text.trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    return t.slice(0, 20_000);
  }
}
