/*
 * Cutting the quoted history off an email reply, so the inbox shows what the person wrote now.
 * Mail apps quote earlier emails in different ways; these are the common ones:
 *   Gmail / Apple Mail:  "On Mon, 7 Dec 2026 at 10:00, Asha <asha@x.com> wrote:"
 *   Outlook:             "-----Original Message-----" or a "From: … Sent: …" block
 *   Mobile apps:         "Sent from my iPhone" after the reply
 *   Plain quoting:       lines starting with ">"
 * Anything we cut is kept as fullText and shown under "Show full email".
 */

const QUOTE_HEADERS: RegExp[] = [
  // "On … wrote:" (may wrap over two lines; checked on joined text below too).
  /^on\b.{0,200}\bwrote:\s*$/i,
  /^-{2,}\s*original message\s*-{2,}$/i,
  /^-{2,}\s*forwarded message\s*-{2,}$/i,
  /^_{10,}$/,
  // Outlook header block.
  /^from:\s.+$/i,
  // Other languages Gmail uses often.
  /^le\b.{0,200}\ba écrit\s?:\s*$/i,
  /^am\b.{0,200}\bschrieb\b.{0,200}:\s*$/i,
  /^el\b.{0,200}\bescribió:\s*$/i,
];

const SIGNOFFS: RegExp[] = [
  /^sent from my (iphone|ipad|android|mobile|samsung|galaxy|phone)/i,
  /^sent from (outlook|mail) for /i,
  /^get outlook for /i,
];

// A huge inbound email must never tie up the single worker. These bounds keep the work linear; anything
// past them is quoted history or markup noise that the inbox view doesn't need.
const MAX_REPLY_CHARS = 200_000;
const MAX_HTML_CHARS = 200_000;

/** The reply part of a plain-text email body. */
export function replyPart(body: string): string {
  const capped = body.length > MAX_REPLY_CHARS ? body.slice(0, MAX_REPLY_CHARS) : body;
  const lines = capped.replace(/\r\n?/g, "\n").split("\n");
  const n = lines.length;
  // One backward pass: quotedTail[i] is true when every line from i onward is blank or quoted (">").
  // (Checking that inside the loop with slice().every() was quadratic — minutes on a crafted email.)
  const quotedTail = new Array<boolean>(n + 1);
  quotedTail[n] = true;
  for (let i = n - 1; i >= 0; i--) {
    const t = (lines[i] ?? "").trim();
    quotedTail[i] = (!t || t.startsWith(">")) && (quotedTail[i + 1] as boolean);
  }
  let end = n;
  for (let i = 0; i < n; i++) {
    const line = (lines[i] ?? "").trim();
    const twoLines = `${line} ${(lines[i + 1] ?? "").trim()}`.trim();
    const isOutlookBlock =
      /^from:\s/i.test(line) &&
      lines.slice(i + 1, i + 5).some((l) => /^(sent|date|to|subject):\s/i.test(l.trim()));
    if (
      (QUOTE_HEADERS.some((r) => r.test(line)) && (!/^from:\s/i.test(line) || isOutlookBlock)) ||
      /^on\b.{0,200}\bwrote:\s*$/i.test(twoLines) ||
      // A run of quoted lines (">") after something was written.
      (line.startsWith(">") && i > 0 && (quotedTail[i] as boolean))
    ) {
      end = i;
      break;
    }
    if (SIGNOFFS.some((r) => r.test(line))) {
      end = i;
      break;
    }
  }
  const kept = lines.slice(0, end);
  // Drop the standard signature separator and what follows ("-- " on its own line).
  const sig = kept.findIndex((l) => l === "-- " || l === "--");
  const reply = (sig > 0 ? kept.slice(0, sig) : kept).join("\n").trim();
  // Never return nothing: an email that is all quote (a bare forward) shows as it came.
  return reply || capped.trim();
}

/** Plain text from an HTML body, for emails that have no text part. */
export function htmlToText(html: string): string {
  const capped = html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html;
  return capped
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A plain-text email body as simple HTML (line breaks kept, links clickable). */
export function textToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const linked = escaped.replace(/\bhttps?:\/\/[^\s<]+/g, (url) => `<a href="${url}">${url}</a>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5">${linked.replace(/\n/g, "<br>")}</div>`;
}
