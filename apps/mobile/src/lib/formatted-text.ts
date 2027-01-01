/*
 * WhatsApp's text formatting: *bold*, _italic_, ~strike~, `code`, ```block``` and links. The same rules as the
 * web's components/ui/whatsapp/message-text.tsx, as pieces to draw instead of HTML.
 */

export type TextStyle = { bold?: true; italic?: true; strike?: true; code?: true };
export type TextPiece = { text: string; style: TextStyle; url?: string };

const URL_RE = /\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)"'\]]/g;
const BLOCK_RE = /```([\s\S]+?)```/g;
// Only when the marks hug the words and stand at a word's edge.
const INLINE_RE = /(^|[^\p{L}\p{N}])([*_~`])(?!\s)([^\n]*?[^\s])\2(?![\p{L}\p{N}])/gu;
const styles: Record<string, TextStyle> = {
  "*": { bold: true },
  _: { italic: true },
  "~": { strike: true },
  "`": { code: true },
};

function inline(text: string, style: TextStyle): TextPiece[] {
  const out: TextPiece[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const [whole, lead = "", mark = "", inner = ""] = m;
    const start = m.index + lead.length;
    if (start > last) out.push({ text: text.slice(last, start), style });
    const next = { ...style, ...styles[mark] };
    out.push(...(mark === "`" ? [{ text: inner, style: next }] : inline(inner, next)));
    last = m.index + whole.length;
  }
  if (last < text.length) out.push({ text: text.slice(last), style });
  return out;
}

function withLinks(text: string): TextPiece[] {
  const out: TextPiece[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    if (m.index > last) out.push(...inline(text.slice(last, m.index), {}));
    out.push({ text: m[0], style: {}, url: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...inline(text.slice(last), {}));
  return out;
}

export function formatText(text: string): TextPiece[] {
  const out: TextPiece[] = [];
  let last = 0;
  for (const m of text.matchAll(BLOCK_RE)) {
    if (m.index > last) out.push(...withLinks(text.slice(last, m.index)));
    out.push({ text: (m[1] ?? "").replace(/^\n|\n$/g, ""), style: { code: true } });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...withLinks(text.slice(last)));
  return out;
}

/** The words without WhatsApp's marks: "our new clinic", not "our *new clinic*". */
export const withoutMarks = (text: string) =>
  formatText(text)
    .map((p) => p.text)
    .join("");

/** The same on one line. */
export const plainWords = (text: string) => withoutMarks(text).replace(/\s+/g, " ");
