import { assertPublicUrl, isPrivateAddress, publicFetch } from "@relay/core/net";

/** fetch that refuses to connect to the server's own network, even after a redirect or DNS change. */
const safeFetch = publicFetch();

/*
 * Turning a knowledge source into plain text: PDF and Word files, text files, and one web page.
 * Web pages are fetched carefully: only public addresses, a few redirects (each checked), a size cap
 * and a time limit, so a business can't point the agent at the server's own network.
 */

const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;

/** How we introduce ourselves to websites (and the name their robots.txt can address us by). */
export const botAgent = "RelayKnowledgeBot/1.0";

export async function fileText(
  bytes: Uint8Array,
  mimeType: string | null,
  fileName: string | null,
): Promise<string> {
  const name = (fileName ?? "").toLowerCase();
  const mime = (mimeType ?? "").toLowerCase();
  if (mime === "application/pdf" || name.endsWith(".pdf")) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  }
  if (mime.includes("officedocument.wordprocessingml") || name.endsWith(".docx")) {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
    return value;
  }
  if (mime.startsWith("text/") || /\.(txt|md|csv)$/.test(name)) return new TextDecoder().decode(bytes);
  throw new Error("This file type can't be read yet. Use PDF, Word (.docx), or a text file.");
}

export { assertPublicUrl, isPrivateAddress };

/** A page couldn't be fetched, and why. `status` is what the site answered, when it did. */
export class PageError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
  }
}

export type FetchedPage = { url: URL } & (
  | { kind: "html" | "text"; body: string }
  | { kind: "pdf"; bytes: Uint8Array }
);

/** Fetches one public address: a web page, plain text or a PDF. Redirects are followed and checked. */
export async function fetchPage(raw: string, opts: { signal?: AbortSignal } = {}): Promise<FetchedPage> {
  let url = await assertPublicUrl(raw);
  for (let hop = 0; hop < 5; hop++) {
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const res = await safeFetch(url, {
      redirect: "manual",
      signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
      headers: { "user-agent": botAgent, accept: "text/html,application/pdf;q=0.9,text/plain;q=0.9" },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      await res.body?.cancel().catch(() => {});
      url = await assertPublicUrl(new URL(res.headers.get("location") as string, url).toString());
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new PageError(`The page answered ${res.status}.`, res.status);
    }
    const type = res.headers.get("content-type") ?? "";
    if (/application\/pdf/.test(type))
      return { url, kind: "pdf", bytes: await readBytes(res, MAX_PDF_BYTES) };
    if (!/text\/html|text\/plain|application\/xhtml/.test(type)) {
      await res.body?.cancel().catch(() => {});
      throw new PageError("That address isn't a web page.");
    }
    const body = decodePage(await readBytes(res, MAX_PAGE_BYTES), type);
    return { url, kind: type.includes("text/plain") ? "text" : "html", body };
  }
  throw new PageError("The page redirected too many times.");
}

/** Fetches one public page and returns its title and readable text. */
export async function pageText(raw: string): Promise<{ title: string; text: string }> {
  return textOfPage(await fetchPage(raw));
}

/** The title and readable text of a fetched page or PDF. */
export async function textOfPage(page: FetchedPage): Promise<{ title: string; text: string }> {
  if (page.kind === "pdf")
    return {
      title: decodeURIComponent(page.url.pathname.split("/").pop() ?? "").replace(/\.pdf$/i, "") || "PDF",
      text: await fileText(page.bytes, "application/pdf", null),
    };
  if (page.kind === "text") return { title: page.url.hostname, text: page.body };
  return htmlToText(page.body, page.url.hostname);
}

/**
 * Downloads one public file (a product photo link in an import), with the same address checks as
 * pages, a few checked redirects, and a size cap. Throws with a reason people can act on.
 */
export async function fetchPublicFile(
  raw: string,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  let url = await assertPublicUrl(raw);
  for (let hop = 0; hop < 4; hop++) {
    const res = await safeFetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
      headers: { "user-agent": "RelayCatalogBot/1.0", accept: "image/*,video/*,audio/*,application/pdf" },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = await assertPublicUrl(new URL(res.headers.get("location") as string, url).toString());
      continue;
    }
    if (!res.ok) throw new Error(`The link answered ${res.status}.`);
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > maxBytes) throw new Error("The file at that link is too big.");
    const reader = res.body?.getReader();
    if (!reader) throw new Error("The link had no file.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("The file at that link is too big.");
      }
      chunks.push(value);
    }
    return {
      bytes: new Uint8Array(Buffer.concat(chunks)),
      contentType: (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "",
    };
  }
  throw new Error("The link redirected too many times.");
}

/** Reads at most `max` bytes; the rest of a longer page is left. */
async function readBytes(res: Response, max: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** The page's characters, by the encoding it says it uses (older sites aren't always UTF-8). */
function decodePage(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 2048));
  const name =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(name || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/*
 * Reading HTML from anyone's site: every search below moves forward through the page once, so a page
 * built to be slow (thousands of tags that never close) takes no longer than any other of its size.
 */

/** Readable text from HTML: no scripts, styles or navigation chrome, blocks on their own lines. */
export function htmlToText(html: string, fallbackTitle = ""): { title: string; text: string } {
  const title = decode(/<title[^<>]*>([^<]{0,500})/i.exec(html)?.[1]?.trim() ?? "") || fallbackTitle;
  return { title, text: tagsToText(cut(withoutCode(html), ["nav", "footer"])) };
}

/** The words in a page's footers, where opening hours, address and phone usually are. */
export function footerText(html: string): string {
  const page = withoutCode(html);
  return tagsToText(
    blocks(page, "footer")
      .map(([from, to]) => page.slice(from, to))
      .join("\n"),
  );
}

/** Where each `<tag …>…</tag>` starts and ends. One that never closes ends the search. */
function blocks(html: string, tag: string): [number, number][] {
  const open = tag === "!--" ? /<!--/g : new RegExp(`<${tag}\\b`, "gi");
  const close = tag === "!--" ? /-->/g : new RegExp(`</${tag}\\s*>`, "gi");
  const out: [number, number][] = [];
  for (let m = open.exec(html); m; m = open.exec(html)) {
    close.lastIndex = m.index;
    const end = close.exec(html);
    if (!end) break;
    const to = end.index + end[0].length;
    out.push([m.index, to]);
    open.lastIndex = to;
  }
  return out;
}

function cut(html: string, tags: string[]): string {
  let out = html;
  for (const tag of tags) {
    const found = blocks(out, tag);
    if (!found.length) continue;
    const kept: string[] = [];
    let at = 0;
    for (const [from, to] of found) {
      kept.push(out.slice(at, from));
      at = to;
    }
    kept.push(out.slice(at));
    out = kept.join(" ");
  }
  return out;
}

/** The page without anything that isn't words on it. */
export const withoutCode = (html: string) =>
  cut(html, ["!--", "script", "style", "noscript", "svg", "template", "iframe", "head"]);

const cellText = (html: string) =>
  decode(html.replace(/<[^<>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
const asHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** The price some tables repeat in a heading: "Basic From $23 a month" is the column "Basic". */
const headingPrice =
  /\s*(?:\bfrom\s+)?(?:[$€£₹¥]|\b(?:aed|inr|usd|sar|qar|rs\.?))\s?\d.*$|\s+(?:custom pricing|contact (?:us|sales))$/i;
/** A heading longer than this is no heading. */
const MAX_LABEL = 80;

/**
 * A table with a heading per column, with each value next to its heading: "Extra user | Basic: $15 |
 * Growth: $12". Read as plain text it would be "Extra user $15 $12", and nobody could tell which plan
 * pays what. Anything that isn't a simple table is left as it is.
 */
function labelTables(html: string): string {
  const out: string[] = [];
  let at = 0;
  for (const [from, to] of blocks(html, "table")) {
    out.push(html.slice(at, from), labelTable(html.slice(from, to)));
    at = to;
  }
  out.push(html.slice(at));
  return out.join("");
}

function labelTable(table: string): string {
  // A table inside a table, or cells over several rows: the columns can't be counted.
  if (table.toLowerCase().indexOf("<table", 1) > 0 || /\browspan\s*=\s*["']?(?!1\b)\d/i.test(table))
    return table;
  const rows = table
    .split(/<tr\b[^<>]*>/i)
    .slice(1)
    .map((row) => ({
      wide: /\bcolspan\s*=\s*["']?(?!1\b)\d/i.test(row),
      heads: (row.match(/<th\b/gi) ?? []).length,
      cells: row
        .split(/<t[dh]\b[^<>]*>/i)
        .slice(1)
        .map(cellText),
    }));
  const head = rows[0];
  // Two columns are clear as they are. The corner may be an ordinary, empty cell.
  if (!head || head.wide || head.cells.length < 3 || head.heads < head.cells.length - 1) return table;
  const labels = head.cells.map((c) => c.replace(headingPrice, "") || c);
  if (labels.slice(1).some((l) => !l || l.length > MAX_LABEL)) return table;
  const lines = rows.map((row, i) => {
    if (i === 0) return row.cells.filter(Boolean).join(" | ");
    if (row.wide || row.cells.length !== labels.length) return row.cells.filter(Boolean).join(" ");
    return row.cells
      .map((c, n) => (c && n ? `${labels[n]}: ${c}` : c))
      .filter(Boolean)
      .join(" | ");
  });
  const caption = blocks(table, "caption").map(([from, to]) => cellText(table.slice(from, to)));
  return `\n${[...caption, ...lines]
    .filter(Boolean)
    .map((l) => `<p>${asHtml(l)}</p>`)
    .join("")}`;
}

function tagsToText(html: string): string {
  const body = labelTables(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/(p|div|section|article|li|tr|dt|dd|h[1-6]|ul|ol|dl|table|header|footer|address|main)>/gi,
      "\n",
    )
    .replace(/<li\b[^<>]*>/gi, "\n- ")
    .replace(/<[^<>]+>/g, " ");
  return decode(body)
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** The contents of a page's `<script type="application/ld+json">` blocks. */
export function structuredData(html: string): string[] {
  return blocks(html, "script").flatMap(([from, to]) => {
    const start = html.slice(from, from + 500);
    const gt = start.indexOf(">");
    if (gt < 0 || !/application\/ld\+json/i.test(start.slice(0, gt))) return [];
    const inner = html.slice(from + gt + 1, to);
    return [inner.slice(0, inner.lastIndexOf("</"))];
  });
}

/** HTML's character codes as characters. */
export function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1]?.toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return entities[code.toLowerCase()] ?? m;
  });
}
