import { translatableText } from "@relay/core/inbox-format";
import type { Message } from "@relay/core/inbox-types";
import { type LanguageCode, languages } from "@relay/core/languages";

/** A message in another language as it's kept with it; `text` is null when it needed none. */
export type Kept = { text: string | null; language: string };
export type Choice = { to: LanguageCode; chats: string[] };

/** The phone's safe store takes small things only, so the oldest chat falls out. */
const MOST = 40;

/** What was kept on the phone; the phone's own language when nothing useful was. */
export function readChoice(kept: string | null, phone: LanguageCode): Choice {
  try {
    const c = JSON.parse(kept ?? "") as Partial<Choice>;
    return {
      to: languages.some((l) => l.code === c.to) ? (c.to as LanguageCode) : phone,
      chats: Array.isArray(c.chats) ? c.chats.filter((x) => typeof x === "string").slice(-MOST) : [],
    };
  } catch {
    return { to: phone, chats: [] };
  }
}

export const keepChat = (chats: string[], id: string, on: boolean) =>
  [...chats.filter((x) => x !== id), ...(on ? [id] : [])].slice(-MOST);

export const keptIn = (m: Message, to: string): Kept | null =>
  (m.content.translations as Record<string, Kept> | undefined)?.[to] ?? null;

/** Which of a customer's messages still need it: the newest first, a few at a time. */
export const toTranslate = (messages: Message[], to: string, tried: ReadonlySet<string>, most: number) =>
  messages
    .filter(
      (m) =>
        m.direction === "inbound" &&
        !keptIn(m, to) &&
        !tried.has(`${to}:${m.id}`) &&
        !!translatableText(m.type, m.content),
    )
    .slice(-most)
    .map((m) => m.id);

/** What was translated, but is missing in a chat again: an older answer that was still on its way replaced it. */
export const lost = (messages: Message[], to: string, got: ReadonlyMap<string, Kept>): Record<string, Kept> =>
  Object.fromEntries(
    messages.flatMap((m) => {
      const one = keptIn(m, to) ? undefined : got.get(`${to}:${m.id}`);
      return one ? [[m.id, one]] : [];
    }),
  );
