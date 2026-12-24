import { assertPublicUrl, publicFetch, readCapped } from "@relay/core/net";
import { botAgent, decode, structuredData, withoutCode } from "./extract";

/*
 * Finding a business's useful pages: its sitemap and the links on its first page, ranked so prices,
 * services, contact and questions come before blog posts, and robots.txt respected.
 */

const safeFetch = publicFetch();
const SMALL_FILE_BYTES = 2 * 1024 * 1024;
const MAX_ADDRESSES = 3_000;

/* ------------------------------------------------------------------ robots.txt */

type Rule = { allow: boolean; path: string };
export type Robots = { allowed: (url: URL) => boolean; sitemaps: string[] };

const everything: Robots = { allowed: () => true, sitemaps: [] };

/** The rules for our bot (its own group when there is one, else everyone's) and any sitemaps named. */
export function parseRobots(text: string): Robots {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  const sitemaps: string[] = [];
  let open = false;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*(?:#.*)?$/i.exec(line);
    if (!m) continue;
    const key = (m[1] as string).toLowerCase();
    const value = m[2] ?? "";
    if (key === "sitemap") sitemaps.push(value);
    else if (key === "user-agent") {
      // Several names in a row share the rules that follow.
      if (!open) groups.push({ agents: [], rules: [] });
      groups.at(-1)?.agents.push(value.toLowerCase());
      open = true;
    } else if (key === "allow" || key === "disallow") {
      open = false;
      // An empty Disallow means nothing is disallowed.
      if (value) groups.at(-1)?.rules.push({ allow: key === "allow", path: value });
    } else open = false;
  }
  const us = botAgent.split("/")[0]?.toLowerCase() ?? "";
  const own = groups.filter((g) => g.agents.some((a) => a !== "*" && a && us.startsWith(a)));
  const rules = (own.length ? own : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
  return {
    sitemaps,
    allowed: (url) => {
      const target = `${url.pathname}${url.search}`;
      let best: Rule | null = null;
      // The longest matching rule wins; on a tie, allow does.
      for (const r of rules)
        if (
          matches(r.path, target) &&
          (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))
        )
          best = r;
      return best?.allow ?? true;
    },
  };
}

/** robots.txt patterns: a prefix, with * for anything and $ for the end. No regular expression is built. */
function matches(pattern: string, target: string): boolean {
  const end = pattern.endsWith("$");
  const parts = (end ? pattern.slice(0, -1) : pattern).split("*");
  if (!target.startsWith(parts[0] ?? "")) return false;
  let at = (parts[0] ?? "").length;
  for (const part of parts.slice(1)) {
    const next = target.indexOf(part, at);
    if (next < 0) return false;
    at = next + part.length;
  }
  if (!end) return true;
  const last = parts.at(-1) ?? "";
  return parts.length === 1 ? target.length === at : last === "" || target.endsWith(last);
}

async function smallFile(address: string, signal: AbortSignal): Promise<string | null> {
  try {
    let url = await assertPublicUrl(address);
    for (let hop = 0; hop < 4; hop++) {
      const res = await safeFetch(url, {
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(6_000)]),
        headers: { "user-agent": botAgent, accept: "text/plain,application/xml,text/xml;q=0.9" },
      });
      const to = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && to) {
        await res.body?.cancel().catch(() => {});
        url = await assertPublicUrl(new URL(to, url).toString());
        continue;
      }
      if (!res.ok || /text\/html/.test(res.headers.get("content-type") ?? "")) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      return await readCapped(res, SMALL_FILE_BYTES);
    }
  } catch {
    // No robots.txt or sitemap (or a broken one): carry on without it.
  }
  return null;
}

export async function readRobots(site: URL, signal: AbortSignal): Promise<Robots> {
  const text = await smallFile(new URL("/robots.txt", site).toString(), signal);
  return text ? parseRobots(text) : everything;
}

/* ------------------------------------------------------------------ pages */

/** An address worth reading, with the words of the link that led there. */
export type PageLink = { url: string; label: string };

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");
export const sameSite = (a: URL, b: URL) => bareHost(a.hostname) === bareHost(b.hostname);

/** One page, one address: no fragment, no tracking, no trailing slash differences. */
export function pageKey(url: URL): string {
  const search = new URLSearchParams(
    [...url.searchParams].filter(([k]) => !/^(utm_|fbclid|gclid|ref$|source$)/i.test(k)),
  ).toString();
  return `${bareHost(url.hostname)}${url.pathname.replace(/\/+$/, "") || "/"}${search ? `?${search}` : ""}`;
}

/** The links on a page that stay on the same site. Looks a fixed distance ahead of each one. */
export function linksIn(page: string, base: URL): PageLink[] {
  const html = withoutCode(page);
  const out: PageLink[] = [];
  const open = /<a\s/gi;
  for (let m = open.exec(html); m && out.length < MAX_ADDRESSES; m = open.exec(html)) {
    const piece = html.slice(m.index, m.index + 2_500);
    const gt = piece.indexOf(">");
    if (gt < 0) continue;
    const h = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(piece.slice(0, gt + 1));
    const href = decode((h?.[1] ?? h?.[2] ?? h?.[3] ?? "").trim());
    if (!href || /^(#|javascript:|mailto:|tel:|data:)/i.test(href) || !URL.canParse(href, base)) continue;
    const url = new URL(href, base);
    if (!/^https?:$/.test(url.protocol) || !sameSite(url, base)) continue;
    url.hash = "";
    const rest = piece.slice(gt + 1);
    const end = rest.search(/<\/a\s*>/i);
    const label = decode((end < 0 ? "" : rest.slice(0, end)).replace(/<[^<>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
    out.push({ url: url.toString(), label });
  }
  return out;
}

/** Addresses in the site's sitemap (and, when it is an index, in its most useful parts). */
export async function sitemapLinks(site: URL, robots: Robots, signal: AbortSignal): Promise<PageLink[]> {
  const first = robots.sitemaps.filter((s) => URL.canParse(s) && sameSite(new URL(s), site)).slice(0, 2);
  const queue = first.length ? first : [new URL("/sitemap.xml", site).toString()];
  const out: PageLink[] = [];
  const addresses = (xml: string) =>
    [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)].map((m) => decode(m[1] as string));
  const files = await Promise.all(queue.map((address) => smallFile(address, signal)));
  const parts: string[] = [];
  for (const xml of files) {
    if (!xml) continue;
    if (/<sitemapindex\b/i.test(xml)) parts.push(...addresses(xml));
    else out.push(...addresses(xml).map((url) => ({ url, label: "" })));
  }
  const useful = parts
    .filter((s) => URL.canParse(s) && sameSite(new URL(s), site))
    .sort(
      (a, b) => Number(/post|blog|tag|author|news/i.test(a)) - Number(/post|blog|tag|author|news/i.test(b)),
    )
    .slice(0, 3);
  for (const xml of await Promise.all(useful.map((address) => smallFile(address, signal))))
    if (xml) out.push(...addresses(xml).map((url) => ({ url, label: "" })));
  return out.filter((l) => URL.canParse(l.url) && sameSite(new URL(l.url), site)).slice(0, MAX_ADDRESSES);
}

/** What makes a page worth reading, most useful first. English plus the words Gulf and Indian sites use. */
const worth: [RegExp, number][] = [
  [/pric|rates?\b|tariff|fees?\b|cost|packages?|أسعار|الاسعار|कीमत|വില/i, 12],
  [/\bmenu|قائمة/i, 11],
  [/services?|treatments?|what-we-do|solutions|خدمات|सेवा/i, 10],
  [/faqs?|questions|help\b|الأسئلة/i, 9],
  [/contact|location|find-us|branches|visit|hours|timings?|اتصل|تواصل|संपर्क/i, 9],
  [/about|who-we-are|our-story|من-نحن/i, 6],
  [/book|appointment|reserv/i, 6],
  [/deliver|shipping|returns?\b|refund|warranty|cancel/i, 6],
  [/products?|shop|store|collections?|courses?|rooms?|properties|classes|منتجات/i, 5],
  [/doctors?|team|staff|dentists?|stylists?/i, 3],
];
const worthless =
  /blog|news|article|press|\btags?\b|archive|author|success|thank|confirm|\/page\/\d|career|jobs?\b|login|log-in|sign-?in|sign-?up|account|cart|checkout|wishlist|privacy|terms|cookie|sitemap|wp-(admin|content|json|login)|feed\b|search|compare|\/\d{4}\/\d{2}\//i;
const notPages =
  /\.(jpe?g|png|gif|webp|svg|ico|css|js|json|xml|zip|rar|docx?|xlsx?|pptx?|mp[34]|mov|avi|woff2?|ttf|apk|dmg|exe)$/i;

function score(link: PageLink, home: URL): number {
  if (/['"{}<>+]|%7B|%22/i.test(link.url)) return -100; // A template, not an address.
  const url = new URL(link.url);
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep it as written.
  }
  if (notPages.test(path)) return -100;
  const words = `${path} ${link.label}`;
  const depth = path.split("/").filter(Boolean).length;
  let points = 0;
  for (const [re, value] of worth) if (re.test(words)) points = Math.max(points, value);
  if (worthless.test(path)) points -= 15;
  // A PDF is only worth its size when it is a menu or a price list.
  if (/\.pdf$/i.test(path)) points = points >= 9 ? points + 1 : -100;
  // Linked from the first page: the business thinks it matters.
  if (link.label) points += 2;
  points -= Math.max(0, depth - 1) * 2;
  if (url.search) points -= 3;
  // A translated copy of the site adds nothing new.
  const locale = /^\/([a-z]{2}(?:-[a-z]{2})?)(?=\/|$)/i;
  const theirs = locale.exec(path)?.[1]?.toLowerCase();
  if (theirs && theirs !== locale.exec(home.pathname)?.[1]?.toLowerCase()) points -= 12;
  return points;
}

/** The best `max` pages besides the first one, best first, with no one part of the site taking over. */
export function choosePages(links: PageLink[], home: URL, robots: Robots, max: number): PageLink[] {
  const best = new Map<string, { link: PageLink; points: number }>();
  const homeKey = pageKey(home);
  for (const link of links) {
    const url = new URL(link.url);
    const key = pageKey(url);
    if (key === homeKey || !robots.allowed(url)) continue;
    const points = score(link, home);
    const known = best.get(key);
    if (!known || points > known.points) best.set(key, { link, points });
  }
  const ranked = [...best.values()].filter((x) => x.points > -4).sort((a, b) => b.points - a.points);
  const perPart = new Map<string, number>();
  const chosen: PageLink[] = [];
  let pdfs = 0;
  for (const { link } of ranked) {
    if (chosen.length >= max) break;
    const path = new URL(link.url).pathname;
    if (/\.pdf$/i.test(path) && ++pdfs > 2) continue;
    const parts = path.split("/").filter(Boolean);
    if (parts.length > 1) {
      const part = parts[0] as string;
      const n = perPart.get(part) ?? 0;
      if (n >= Math.ceil(max / 2)) continue;
      perPart.set(part, n + 1);
    }
    chosen.push(link);
  }
  return chosen;
}

/* ------------------------------------------------------------------ details sites publish for search engines */

/** " a month" for an offer paid again and again, when the page's details say so. */
function paidEvery(offer: Record<string, unknown>): string {
  const spec = (
    Array.isArray(offer.priceSpecification) ? offer.priceSpecification[0] : offer.priceSpecification
  ) as Record<string, unknown> | undefined;
  if (!spec || typeof spec !== "object") return "";
  const every = `${spec.billingDuration ?? ""} ${spec.unitText ?? ""} ${spec.unitCode ?? ""}`.toUpperCase();
  if (/\bP1M\b|\bMONTH\b|\bMON\b/.test(every)) return " a month";
  if (/\bP1Y\b|\bYEAR\b|\bANN\b/.test(every)) return " a year";
  return /\bP1W\b|\bWEEK\b|\bWEE\b/.test(every) ? " a week" : "";
}

/** Opening hours, address, phone and prices from a page's structured data, as plain lines. */
export function structuredDetails(html: string): string {
  const lines: string[] = [];
  const add = (label: string, value: unknown) => {
    const text = Array.isArray(value) ? value.filter((v) => typeof v === "string").join(", ") : value;
    if ((typeof text === "string" && text.trim()) || typeof text === "number")
      lines.push(`${label}: ${String(text).trim().slice(0, 300)}`);
  };
  let left = 400;
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 6 || left-- <= 0) return;
    if (Array.isArray(node)) {
      for (const n of node) visit(n, depth + 1);
      return;
    }
    const o = node as Record<string, unknown>;
    add("Phone", o.telephone);
    add("Opening hours", o.openingHours);
    add("Price range", o.priceRange);
    const a = o.address;
    if (typeof a === "string") add("Address", a);
    else if (a && typeof a === "object" && !Array.isArray(a)) {
      const p = a as Record<string, unknown>;
      const country = p.addressCountry;
      add(
        "Address",
        [
          p.streetAddress,
          p.addressLocality,
          p.addressRegion,
          p.postalCode,
          typeof country === "string" ? country : null,
        ]
          .filter((v) => typeof v === "string" && v.trim())
          .join(", "),
      );
    }
    const specs = o.openingHoursSpecification;
    for (const s of (Array.isArray(specs) ? specs : specs ? [specs] : []).slice(0, 14)) {
      const h = s as Record<string, unknown>;
      const days = (Array.isArray(h.dayOfWeek) ? h.dayOfWeek : [h.dayOfWeek])
        .filter((d): d is string => typeof d === "string")
        .map((d) => d.replace(/^https?:\/\/schema\.org\//, ""));
      if (days.length && h.opens && h.closes)
        add("Opening hours", `${days.join(", ")} ${h.opens} to ${h.closes}`);
    }
    if (typeof o.name === "string" && o.offers && typeof o.offers === "object") {
      const offers = (Array.isArray(o.offers) ? o.offers : [o.offers]).filter(
        (f): f is Record<string, unknown> => !!f && typeof f === "object",
      );
      // Offers with a name of their own are plans or options; the rest are one thing sold in several ways.
      const named = offers.some((f) => typeof f.name === "string" && f.name.trim());
      for (const f of offers.slice(0, named ? 20 : 3)) {
        const name = typeof f.name === "string" && f.name.trim() ? f.name.trim() : o.name;
        if (f.price !== undefined && f.price !== null)
          add(
            name.slice(0, 120),
            `${typeof f.priceCurrency === "string" ? `${f.priceCurrency} ` : ""}${f.price}${paidEvery(f)}`,
          );
      }
    }
    for (const [k, v] of Object.entries(o))
      if (typeof v === "object" && !["address", "openingHoursSpecification", "offers", "review"].includes(k))
        visit(v, depth + 1);
  };
  for (const data of structuredData(html)) {
    try {
      visit(JSON.parse(data.trim()), 0);
    } catch {
      // Broken structured data is common; the page's own words are still read.
    }
  }
  return [...new Set(lines)].slice(0, 60).join("\n");
}
