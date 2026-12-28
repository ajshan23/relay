/*
 * What may leave Relay in an error report: what went wrong and where, never what a customer wrote or how
 * to reach them. Errors carry both: a failed database statement has the whole message in its text, a
 * failed request has a token in its address. Everything textual passes through here before it is sent.
 * Used on the server and in the browser, so it has no dependencies.
 */

const MAX_TEXT = 500;

const rules: [RegExp, string][] = [
  // Drizzle: "Failed query: insert into … \nparams: Asha,9198…,Hello". The statement helps; the values don't.
  [/\n?\s*params:[\s\S]*$/i, " [values removed]"],
  // Postgres: 'Key (phone)=(9198…) already exists', 'invalid input syntax for type json: "…"'.
  [/=\((?:[^()]|\([^()]*\))*\)/g, "=(…)"],
  [/(invalid input (?:syntax|value) for [^:]+: )[\s\S]*$/i, "$1…"],
  // Tokens and keys: Bearer …, sk-…, EAAG… (Meta), our own keys, JWTs, and long random strings.
  [/\b(bearer|basic)\s+[\w.~+/=-]+/gi, "$1 …"],
  [/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, "[token]"],
  [/\b(?:sk|pk|rk|key|EAA)[-_]?[A-Za-z0-9][\w-]{15,}/g, "[key]"],
  // An automation's own link (whoever has it can start it), and a customer's own link for an answer.
  [/(\/webhooks\/(?:in|answer)\/)[\w.-]+/g, "$1…"],
  // Everything after ? in an address, and the user and password in one.
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]*:[^\s/@]*@/gi, "$1…@"],
  [/(\/[^\s?"'<>]*)\?[^\s"'<>]*/g, "$1?…"],
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "[email]"],
];

/**
 * Something quoted. Names from our own code stay ("message_account_external_uidx", "providerMeta"); what
 * reads like words or a name goes, since parser errors quote the text they stumbled over.
 */
const QUOTED = /(["“])((?:(?!["”])[\s\S]){3,}?)(["”])/g;
const CODE_NAME = /^[a-z][\w.:/-]*$/;

/** Relay's own ids (conv_01h…, org_…) and long hexadecimal ids: harmless, and needed to find things. */
const OWN_ID = /\b[a-z]{2,6}_[0-9a-z]{20,40}\b/g;
/** Phone numbers: 8 to 15 digits, with the usual spaces and signs between them. */
const PHONE = /(?<![\w.])\+?\d(?:[\s().-]?\d){7,14}(?![\w])/g;

/** Text that's safe to send: values, addresses, tokens and phone numbers taken out, and not too long. */
export function cleanText(text: string): string {
  // Enough of a very long one; the rest wouldn't be sent anyway.
  let out = text.slice(0, 8_000);
  for (const [find, put] of rules) out = out.replace(find, put);
  out = out.replace(QUOTED, (all, _, inside) => (CODE_NAME.test(inside) ? all : '"…"'));
  // Ids are set aside while numbers are looked for, so one never loses its digits.
  const ids: string[] = [];
  out = out.replace(OWN_ID, (id) => `⟦${ids.push(id) - 1}⟧`);
  out = out.replace(PHONE, "[number]");
  out = out.replace(/⟦(\d+)⟧/g, (_, i) => ids[Number(i)] ?? "");
  return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT)}…` : out;
}

/** The path of an address, with Relay's ids as they are and nothing after "?". */
export function cleanPath(address: string): string {
  try {
    const url = new URL(address, "http://relay.invalid");
    const host = url.host === "relay.invalid" ? "" : `${url.protocol}//${url.host}`;
    return cleanText(host + url.pathname);
  } catch {
    return cleanText(address.split(/[?#]/)[0] ?? "");
  }
}

/** The error itself, or what a library wrapped it in, "Failed query" → the database's own reason. */
export function rootCause(error: Error): Error {
  let at = error;
  for (let i = 0; i < 5 && at.cause instanceof Error; i++) at = at.cause;
  return at;
}
