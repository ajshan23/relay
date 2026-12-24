import { z } from "zod";
import { type BookingRange, bookingRangeSchema } from "./bookings";

/*
 * Getting to know a business from its website, files or notes: what is kept, the checks that stop
 * invented facts, and the words saved as the "Business facts" note. Shared by the API, the worker and
 * the web app, so it holds no Node-only code.
 *
 * The model proposes, code decides: a price, opening time, address or phone number is kept only when it
 * can be found in the text it is said to come from.
 */

export type LearnKind = "website" | "files" | "text";

/** One thing being read: a page, a file or the notes someone typed. */
export type LearnItem = {
  title: string;
  /** website: the page's address. */
  url?: string;
  /** The knowledge it became. */
  sourceId?: string;
  state: "waiting" | "reading" | "read" | "skipped";
};

/** The steps of a business's first day, in order. */
export const startSteps = [
  "learned",
  "tried",
  "taught",
  /** Kept an answer found in their own chats. */
  "chats_learned",
  /** Someone opened the link to try her. */
  "shared",
  "whatsapp_connected",
  /** Testing on the real number began. */
  "tested",
  "live",
  "first_customer",
] as const;
export type StartStep = (typeof startSteps)[number];

/** Why a business couldn't be read. */
export type LearnErrorCode =
  | "not_found"
  | "blocked"
  | "unreachable"
  | "not_a_page"
  | "no_text"
  | "ai_failed"
  | "stopped";

export type FactService = {
  name: string;
  /** The exact amount, or null when there is none, or it's a "from" price or a range. */
  price: number | null;
  /** As the business writes it: "AED 350", "from ₹800", "₹500–700". */
  priceText: string | null;
  currency: string | null;
  durationMinutes: number | null;
  /** The page or file it's on. */
  source: string | null;
  /** Once added to the catalogue. */
  itemId?: string;
};

export type BusinessFacts = {
  summary: string;
  /** What they mostly sell, for the catalogue: services, products or a menu. */
  sells: "service" | "product" | "menu_item";
  /** The starting job for the agent (see agentStarters). */
  job: "front_desk" | "sales" | "support";
  /** null until the price list has been read. */
  services: FactService[] | null;
  hours: BookingRange[];
  hoursText: string | null;
  address: string | null;
  phone: string | null;
  /** What customers are likely to ask that the text answers. */
  questions: string[];
  /** What customers are likely to ask that the text doesn't answer (each one tried on the agent first). */
  missing: string[];
  /** The questions have been tried on the agent: she's ready to be asked. */
  tried: boolean;
};

export const learnLimits = {
  /** Pages read from one website, the first page included. */
  pages: 15,
  /** Files in one go. */
  files: 5,
  /** Runs one business may start in a day. */
  runsPerDay: 12,
  services: 30,
  /** Typed or pasted notes. */
  textChars: 30_000,
} as const;

/** Longest message someone trying the agent from a link can send. */
export const tryChars = 1_000;

/* ------------------------------------------------------------------ what the model is asked for */

/*
 * The shape is easy to please on purpose: lengths, times and counts are put right in code afterwards, so
 * one over-long quote or odd time never costs the rest of the answer.
 */
const words = z.string().default("");

/** The first question to the model: who they are, when they're open, and what customers ask. */
export const profileInput = z.object({
  summary: words.describe("What the business does and for whom, in one or two plain sentences."),
  sells: z
    .enum(["service", "product", "menu_item"])
    .describe("What it mostly sells: services, products, or food and drink."),
  job: z
    .enum(["front_desk", "sales", "support"])
    .describe(
      "front_desk: bookings and general questions. sales: helping people choose and buy. support: helping with something already bought.",
    ),
  hours: z
    .array(z.object({ day: z.number(), from: z.string(), to: z.string() }))
    .describe('Opening hours, 1 = Monday to 7 = Sunday, 24-hour times like "09:00". Empty when not stated.'),
  hoursQuote: words.describe("The words the hours come from, copied exactly. Empty when none."),
  address: words.describe("The address, copied exactly. Empty when not stated."),
  phone: words.describe("The main phone number, copied exactly. Empty when not stated."),
  questions: z
    .array(z.string())
    .describe("Up to 5 questions a customer would send on WhatsApp that the text clearly answers."),
  missing: z
    .array(z.string())
    .describe("Up to 3 common questions for this kind of business that the text does not answer."),
});
export type ProfileInput = z.infer<typeof profileInput>;

/** The second: what they sell and for how much. */
export const servicesInput = z.object({
  services: z.array(
    z.object({
      name: words.describe("The service, product or plan, as the business names it."),
      price: z.number().nullable().describe("The exact price as a number, or null."),
      priceText: words.describe(
        'Only the price as written, with how often it is paid ("from AED 350", "$35 a month, or $23 a month billed yearly"). Never the name, the length or other words. Empty when there is no price.',
      ),
      currency: words.describe("3-letter currency code. Empty when unknown."),
      durationMinutes: z.number().nullable(),
      page: z.number().describe("The number of the page or file it is on."),
      quote: words.describe(
        "The words with the name and price, copied exactly from that page. Under 150 letters.",
      ),
    }),
  ),
});
export type ServicesInput = z.infer<typeof servicesInput>;

const cutTo = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max).trim();

/* ------------------------------------------------------------------ checking what it says */

/** Arabic-Indic, Persian and Devanagari digits as 0–9. */
export function plainDigits(s: string): string {
  return s.replace(/[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F]/g, (d) => {
    const c = d.charCodeAt(0);
    return String(c - (c >= 0x966 ? 0x966 : c >= 0x6f0 ? 0x6f0 : 0x660));
  });
}

const squash = (s: string) =>
  plainDigits(s).normalize("NFKC").toLowerCase().replace(/[‐-―]/g, "-").replace(/\s+/g, " ").trim();

/** Every number written in a text: "1,200.50", "1 200" and "1.200,50" all as their value. */
export function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  const add = (s: string) => {
    const n = Number(s);
    if (Number.isFinite(n)) out.add(n);
  };
  for (const m of plainDigits(text).matchAll(/\d+(?:[.,\u00a0\u202f' ]\d+)*/g)) {
    const raw = m[0];
    // Separate numbers next to each other ("30 min 250") are read one by one as well.
    for (const part of raw.split(/[\u00a0\u202f ]/)) {
      add(part.replace(/[,']/g, ""));
      if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(part)) add(part.replace(/\./g, "").replace(",", "."));
      if (/^\d+,\d{1,2}$/.test(part)) add(part.replace(",", "."));
    }
    if (/^\d{1,3}([\u00a0\u202f ]\d{3})+([.,]\d{1,2})?$/.test(raw))
      add(raw.replace(/[\u00a0\u202f ]/g, "").replace(",", "."));
  }
  return out;
}

/** True when the words are in the text, whatever the spacing and capitals. */
export function saidIn(quote: string, text: string): boolean {
  const q = squash(quote);
  return q.length >= 2 && squash(text).includes(q);
}

/** How near a price has to be to the name of the thing, when the quoted words can't be found as one. */
const NEAR = 160;
/** A number followed by one of these is a length, a count or a discount, not a price. */
const notMoney =
  /^\s*(%|secs?\b|seconds?\b|mins?\b|minutes?\b|hours?\b|hrs?\b|days?\b|weeks?\b|months?\b|years?\b|sessions?\b|teeth\b|pcs\b|pieces?\b|ml\b|kg\b|g\b|x\b)/;

/**
 * True when this price really belongs to this name in the text: either the quoted words are there and
 * hold both, or the name is there and this is the first price after it. In a table with a column per
 * product, the prices after a name belong to its neighbours too, so any later one isn't trusted.
 */
export function priceIsThere(s: { name: string; price: number; quote: string }, text: string): boolean {
  if (saidIn(s.quote, text) && numbersIn(s.quote).has(s.price)) return true;
  const all = squash(text);
  const name = squash(s.name);
  if (name.length < 3) return false;
  for (let at = all.indexOf(name), n = 0; at >= 0 && n < 20; at = all.indexOf(name, at + 1), n++) {
    const after = all.slice(at + name.length, at + name.length + NEAR);
    for (const m of after.matchAll(/\d+(?:[.,']\d+)*/g)) {
      if (notMoney.test(after.slice((m.index ?? 0) + m[0].length))) continue;
      if (numbersIn(m[0]).has(s.price)) return true;
      break;
    }
  }
  return false;
}

/** "from 350", "350+", "350-500", "starts at", "35 or 23 billed yearly": not one exact price. */
const loosePrice =
  /\b(from|starting|starts|onwards?|upwards?|between|approx|around|up to)\b|\+|\d\s*[-–—~]\s*\D{0,4}\d|\bto\b|\d.*\bor\b.*\d|\b(billed|paid|charged)\s+(yearly|annually|quarterly|half[- ]yearly|upfront)\b/i;

/** A currency, as a code, a sign or a word, in the languages our customers write in. */
const money =
  /[$€£₹¥﷼]|\b(aed|dhs?|dirhams?|inr|rs|rupees?|sar|sr|riyals?|usd|eur|gbp|qar|kwd|bhd|omr|sgd|myr|kd|bd)\b|درهم|ريال|د\.إ|ر\.س|रु/i;

/** True when the words say more than the amount: "AED 299 a month", "₹999/month", "1,000 credits for $10". */
export const priceSaysMore = (priceText: string | null) =>
  /\/\s*\p{L}|(?<!\p{L})(an?|per|each|every|for)\s+(\d+\s*)?\p{L}|\bfor\s+[$€£₹¥]|\b(hourly|daily|weekly|monthly|quarterly|yearly|annually)\b|شهري|سنوي/iu.test(
    priceText ?? "",
  );

/** A phone number, or a big number with nothing near it that says it's money, is never a price. */
function looksLikeMoney(price: number, words: string): boolean {
  if (/^\s*\+?\d[\d\s()-]{7,}$/.test(words)) return false;
  return price < 100_000 || money.test(words);
}

export type LearnText = { title: string; url?: string; text: string };

/**
 * "$55 a month, or $79 a month billed yearly" is the wrong way round: paying for a whole year is never
 * the dearer way to pay for a month. Both amounts are on the page; only their order is put right.
 */
function yearlyIsCheaper(words: string): string {
  const m =
    /^(\S*\d\S*)( (?:a|per) month(?: billed monthly)?,? or )(\S*\d\S*)( (?:a|per) month,? (?:when )?(?:billed|paid) (?:yearly|annually))$/i.exec(
      words,
    );
  if (!m) return words;
  const [, monthly = "", or, yearly = "", rest] = m;
  const [a] = numbersIn(monthly);
  const [b] = numbersIn(yearly);
  return a !== undefined && b !== undefined && b > a ? `${yearly}${or}${monthly}${rest}` : words;
}

type Column = { label: string; value: string };

/** The rows of the page's price tables, as the page reader writes them: "Extra user | Basic: $15 | Growth: $12". */
function priceRows(text: string): { name: string; columns: Column[] }[] {
  return text.split("\n").flatMap((line) => {
    const [name, ...cells] = line.split(" | ");
    const columns = cells.flatMap((c) => {
      const at = c.indexOf(": ");
      return at > 0 ? [{ label: c.slice(0, at).trim(), value: c.slice(at + 2).trim() }] : [];
    });
    const priced = columns.filter(
      (c) => numbersIn(c.value).size && (money.test(c.value) || money.test(c.label)),
    );
    // The same price in every column is simply the price.
    return name?.trim() && new Set(priced.map((c) => c.value)).size > 1
      ? [{ name: squash(name), columns: priced }]
      : [];
  });
}

/** "Basic $15, Growth $12, Scale and Enterprise $8". */
function byColumn(columns: Column[]): string {
  const labels = new Map<string, string[]>();
  for (const c of columns) labels.set(c.value, [...(labels.get(c.value) ?? []), c.label]);
  return [...labels].map(([value, of]) => `${of.join(" and ")} ${value}`).join(", ");
}

/**
 * A price that depends on the column (the plan, the size): all of them in words when the name is the
 * whole row, "wrong" when it names one column but has another one's price.
 */
function columnPrice(s: { name: string; price: number | null }, rows: ReturnType<typeof priceRows>) {
  const name = squash(s.name);
  for (const row of rows) {
    const rest = row.name.startsWith(name) ? row.name.slice(name.length) : null;
    if (rest !== null && (rest === "" || /^\s*[,(:]/.test(rest))) return byColumn(row.columns);
  }
  for (const row of rows) {
    if (!name.includes(row.name)) continue;
    const named = row.columns.filter((c) => name.replace(row.name, " ").includes(squash(c.label)));
    const [one] = named;
    if (named.length === 1 && one && s.price !== null && !numbersIn(one.value).has(s.price)) return "wrong";
  }
  return null;
}

/** The services the text really has. A price that can't be found there is dropped, never the service. */
export function checkServices(input: ServicesInput, pages: LearnText[], currency: string | null) {
  const seen = new Set<string>();
  const out: FactService[] = [];
  const rows = new Map(pages.map((p) => [p, priceRows(p.text)]));
  for (const raw of input.services) {
    if (out.length >= learnLimits.services) break;
    const s = { ...raw, name: cutTo(raw.name, 120), priceText: yearlyIsCheaper(cutTo(raw.priceText, 160)) };
    const page = pages[s.page - 1];
    const key = squash(s.name);
    if (!page || !key || seen.has(key)) continue;
    // "Growth plan" is on a page that says "Growth" under "Our plans".
    const bare = s.name.replace(/\s+(plan|package|pack|membership)$/i, "");
    const named = { ...s, name: saidIn(s.name, page.text) ? s.name : bare };
    const here = saidIn(named.name, page.text);
    const words = s.priceText;
    const priced =
      s.price !== null &&
      s.price > 0 &&
      looksLikeMoney(s.price, words || (saidIn(s.quote, page.text) ? s.quote : "")) &&
      priceIsThere({ ...named, price: s.price }, page.text);
    // A made-up name: neither it nor its price is on that page.
    if (!here && !priced) continue;
    seen.add(key);
    const code = /^[A-Za-z]{3}$/.test(s.currency) ? s.currency.toUpperCase() : currency;
    const loose = loosePrice.test(words);
    // "From AED 350" is checked the same way: by its first amount, with every other one on the page too.
    const [amount] = numbersIn(words);
    const said =
      amount !== undefined &&
      isAmount(words) &&
      looksLikeMoney(amount, words) &&
      everyNumberIn(words, page.text) &&
      (priced || priceIsThere({ ...named, price: amount }, page.text));
    const inTable = columnPrice(s, rows.get(page) ?? []);
    const wrong = inTable === "wrong";
    out.push({
      name: s.name,
      price: priced && !loose && !inTable ? s.price : null,
      priceText: wrong ? null : (inTable?.slice(0, 160) ?? (said ? words : null)),
      currency: !wrong && (inTable || priced || said) ? code : null,
      durationMinutes:
        s.durationMinutes !== null &&
        Number.isInteger(s.durationMinutes) &&
        s.durationMinutes > 0 &&
        s.durationMinutes <= 43_200 &&
        lengthIsThere(s.durationMinutes, page.text)
          ? s.durationMinutes
          : null,
      source: page.url ?? page.title,
    });
  }
  return out;
}

/** Not "in just 60 seconds": without a word for money, the first number has to stand by itself. */
function isAmount(words: string): boolean {
  if (money.test(words)) return true;
  const first = /\d+(?:[.,']\d+)*/.exec(plainDigits(words));
  return (
    !!first &&
    !notMoney.test(
      plainDigits(words)
        .slice(first.index + first[0].length)
        .toLowerCase(),
    )
  );
}

function everyNumberIn(words: string, text: string): boolean {
  const there = numbersIn(text);
  return [...numbersIn(words)].every((n) => there.has(n));
}

/** "60 min", "1 hour", "1.5 hours" for 60, 60 and 90. */
function lengthIsThere(minutes: number, text: string): boolean {
  const n = numbersIn(text);
  return n.has(minutes) || n.has(minutes / 60) || n.has(minutes / 1440);
}

const dayNames = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const dayWord = "(mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday|s|es|rs|ur|nes)?s?\\b";

/**
 * The days a text says it's open, read by rule: "Sat-Thu … Friday closed" → everything but Friday. null
 * when it names no days we understand (another language, or just times).
 */
export function openDaysIn(text: string): Set<number> | null {
  const t = squash(text);
  const open = new Set<number>();
  if (/\b(daily|every ?day|all days|7 days|seven days)\b/.test(t)) for (let d = 1; d <= 7; d++) open.add(d);
  const at = (w: string) => dayNames.indexOf(w) + 1;
  // Ranges first ("sat - thu", which runs over the weekend), then what is left as single days.
  const short = ["mo", "tu", "we", "th", "fr", "sa", "su"];
  const named = t.replace(
    /\b(mo|tu|we|th|fr|sa|su)\s*-\s*(mo|tu|we|th|fr|sa|su)\b/g,
    (_, a: string, b: string) => `${dayNames[short.indexOf(a)]} - ${dayNames[short.indexOf(b)]}`,
  );
  const rest = named.replace(
    new RegExp(`\\b${dayWord}\\s*(?:-|to|till|until|through|thru)\\s*${dayWord}`, "g"),
    (_, from: string, to: string) => {
      for (let d = at(from), n = 0; n < 7; d = (d % 7) + 1, n++) {
        open.add(d);
        if (d === at(to)) break;
      }
      return " ; ";
    },
  );
  const closed = new Set<number>();
  for (const m of rest.matchAll(new RegExp(`\\b${dayWord}`, "g"))) {
    const day = at(m[1] as string);
    // Up to the next day named: "friday closed", "sunday: holiday".
    const after = rest.slice((m.index ?? 0) + m[0].length).split(new RegExp(`\\b${dayWord}`))[0] ?? "";
    const before = rest.slice(Math.max(0, (m.index ?? 0) - 12), m.index);
    if (/^[^0-9]{0,14}\b(closed|holiday|off)\b/.test(after) || /\bclosed (on )?$/.test(before))
      closed.add(day);
    else open.add(day);
  }
  for (const day of closed) open.delete(day);
  return open.size || closed.size ? open : null;
}

/** Opening hours in short: "Mon–Sat 9:00–18:00, Sun closed". */
export function hoursInShort(hours: BookingRange[]): string {
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const time = (t: string) => t.replace(/^0(?=\d:)/, "");
  const byDay = names.map((_, i) =>
    hours
      .filter((r) => r.day === i + 1)
      .sort((a, b) => a.from.localeCompare(b.from))
      .map((r) => `${time(r.from)}–${time(r.to)}`)
      .join(" and "),
  );
  const out: string[] = [];
  for (let i = 0; i < 7; ) {
    let end = i;
    while (end < 6 && byDay[end + 1] === byDay[i]) end++;
    const days = end === i ? names[i] : `${names[i]}–${names[end]}`;
    out.push(`${days} ${byDay[i] || "closed"}`);
    i = end + 1;
  }
  return out.join(", ");
}

/** Opening hours are kept only when their days are the ones the quoted words name. */
function checkHours(hours: BookingRange[], quote: string): BookingRange[] {
  // "9:00" and "24:00" are what people write; we keep "09:00" and "00:00".
  const time = (t: string) =>
    t
      .trim()
      .replace(/^(\d):/, "0$1:")
      .replace(/^24:00$/, "00:00");
  const kept = hours
    .map((r) => ({ day: r.day, from: time(r.from), to: time(r.to) }))
    .filter((r) => bookingRangeSchema.safeParse(r).success)
    .slice(0, 28);
  if (kept.length < hours.length) return [];
  const said = openDaysIn(quote);
  if (!said) return kept;
  const given = new Set(kept.map((r) => r.day));
  const same = given.size === said.size && [...given].every((d) => said.has(d));
  return same ? kept : [];
}

/** The first answer, with anything that can't be found in the text taken out. */
export function checkProfile(p: ProfileInput, pages: LearnText[]): Omit<BusinessFacts, "services" | "tried"> {
  const all = pages.map((x) => x.text).join("\n");
  const hoursThere = !!p.hoursQuote && pages.some((x) => saidIn(p.hoursQuote, x.text));
  const digits = (s: string) => plainDigits(s).replace(/\D/g, "");
  const phone = digits(p.phone);
  // A question has words in it: not a phone number or a heading left on its own.
  const lines = (list: string[]) =>
    [...new Set(list.map((q) => cutTo(q, 160)))].filter(
      (q) => q.split(/\s+/).length > 1 && (q.match(/\p{L}/gu) ?? []).length >= 6,
    );
  return {
    summary: cutTo(p.summary, 500),
    sells: p.sells,
    job: p.job,
    hours: hoursThere ? checkHours(p.hours, p.hoursQuote) : [],
    hoursText: hoursThere ? cutTo(p.hoursQuote, 400) : null,
    address: p.address.trim().length >= 8 && saidIn(p.address, all) ? cutTo(p.address, 300) : null,
    phone: phone.length >= 6 && digits(all).includes(phone) ? cutTo(p.phone, 60) : null,
    questions: lines(p.questions).slice(0, 5),
    missing: lines(p.missing).slice(0, 3),
  };
}

/**
 * What is known after reading something more: a price list added to a website keeps the website's hours
 * and address. What was just read wins where both say something; `read` are the pages and files read
 * again, whose earlier services are replaced (an old price would stay for good otherwise).
 */
export function addFacts(
  before: BusinessFacts | null,
  now: BusinessFacts,
  read: ReadonlySet<string> = new Set(),
): BusinessFacts {
  if (!before) return now;
  const newHours = !!now.hoursText;
  const names = new Set((now.services ?? []).map((s) => squash(s.name)));
  const older = (before.services ?? []).filter(
    (s) => !names.has(squash(s.name)) && (s.itemId || !s.source || !read.has(s.source)),
  );
  // Something already in the catalogue stays marked, so it isn't added twice.
  const inCatalogue = new Map((before.services ?? []).map((s) => [squash(s.name), s.itemId]));
  return {
    ...now,
    summary: now.summary.length >= before.summary.length / 2 ? now.summary : before.summary,
    hours: newHours ? now.hours : before.hours,
    hoursText: now.hoursText ?? before.hoursText,
    address: now.address ?? before.address,
    phone: now.phone ?? before.phone,
    services:
      now.services === null
        ? null
        : [
            ...now.services.map((s) => ({ ...s, itemId: s.itemId ?? inCatalogue.get(squash(s.name)) })),
            ...older,
          ].slice(0, learnLimits.services * 3),
  };
}

/* ------------------------------------------------------------------ what the agent is given */

export const factsTitle = "Business facts";

/** The facts as a note the agent can search. */
export function factsNote(businessName: string, f: BusinessFacts): string {
  const lines = [`${businessName}: ${f.summary}`];
  if (f.hoursText) lines.push(`Opening hours and timings: ${f.hoursText}`);
  if (f.address) lines.push(`Address and location: ${f.address}`);
  if (f.phone) lines.push(`Phone number: ${f.phone}`);
  if (f.services?.length) {
    lines.push("Services and prices:");
    for (const s of f.services) {
      const price =
        s.priceText ?? (s.price !== null ? `${s.currency ? `${s.currency} ` : ""}${s.price}` : null);
      const length = s.durationMinutes ? `, ${s.durationMinutes} minutes` : "";
      lines.push(`- ${s.name}${price ? `: ${price}` : ""}${length}`);
    }
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ addresses */

/** Email services anyone can use: their domain says nothing about the business. */
const sharedMail =
  /^(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|pm|zoho|zohomail|gmx|mail|yandex|rediffmail|fastmail|hey|tutanota|qq|163|126)\./i;

/** The website a work email suggests ("sara@lumendental.com" → "lumendental.com"), or "". */
export function websiteFromEmail(email: string): string {
  const domain = email.split("@")[1]?.trim().toLowerCase() ?? "";
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) || sharedMail.test(domain)) return "";
  // Reserved for testing: never a real site.
  if (/\.(test|example|invalid|localhost)$/.test(domain)) return "";
  return domain;
}

/** What someone typed as a full web address ("lumendental.com" → "https://lumendental.com/"), or null. */
export function websiteAddress(typed: string): string | null {
  const raw = typed.trim();
  if (!raw || /\s/.test(raw)) return null;
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  if (!URL.canParse(full)) return null;
  const url = new URL(full);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  if (!/\.[a-z\u00a1-\uffff-]{2,}$/i.test(url.hostname)) return null;
  url.hash = "";
  return url.toString();
}

/** Addresses that are a page on someone else's site, which can't be read as the business's own. */
export function socialPage(address: string): string | null {
  const host = new URL(address).hostname.replace(/^www\.|^m\./, "");
  const names: Record<string, string> = {
    "instagram.com": "Instagram",
    "facebook.com": "Facebook",
    "fb.com": "Facebook",
    "tiktok.com": "TikTok",
    "linkedin.com": "LinkedIn",
    "youtube.com": "YouTube",
    "x.com": "X",
    "twitter.com": "X",
    "wa.me": "WhatsApp",
    "maps.app.goo.gl": "Google Maps",
    "g.page": "Google Maps",
  };
  return names[host] ?? null;
}

/** The likely currency for a branch, from its time zone. Only a starting point: it can be changed. */
export function currencyFor(timezone: string): string {
  const known: Record<string, string> = {
    "Asia/Dubai": "AED",
    "Asia/Kolkata": "INR",
    "Asia/Calcutta": "INR",
    "Asia/Riyadh": "SAR",
    "Asia/Qatar": "QAR",
    "Asia/Kuwait": "KWD",
    "Asia/Bahrain": "BHD",
    "Asia/Muscat": "OMR",
    "Asia/Singapore": "SGD",
    "Asia/Kuala_Lumpur": "MYR",
    "Europe/London": "GBP",
  };
  return known[timezone] ?? (timezone.startsWith("Europe/") ? "EUR" : "USD");
}
