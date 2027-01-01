import type { Picked } from "./files";

export type SharedIn = { words: string; files: Picked[] };

/** The words and links that came along, each once: some apps give a link twice, by itself and in its text. */
export function sharedWords(items: { shareType: string; value: string }[]): string {
  const words: string[] = [];
  for (const { shareType, value } of items) {
    const v = value.trim();
    if ((shareType !== "text" && shareType !== "url") || !v || words.some((w) => w.includes(v))) continue;
    // A longer text with the same link in it takes the link's place.
    const inside = words.findIndex((w) => v.includes(w));
    if (inside >= 0) words[inside] = v;
    else words.push(v);
  }
  return words.join("\n").slice(0, 4096);
}
