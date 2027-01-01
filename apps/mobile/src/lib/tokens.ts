/** What's being typed at the end of the box: "/tim" looks for a quick reply, "@pri" for a teammate. */
export type Token = { mark: "/" | "@"; query: string; start: number };

export function tokenAt(text: string, mark: Token["mark"]): Token | null {
  const m = text.match(
    mark === "/" ? /(^|\s)\/([\p{L}\p{M}\p{N}_-]*)$/u : /(^|\s)@([\p{L}\p{M}\p{N}_.-]*)$/u,
  );
  if (!m) return null;
  const query = m[2] ?? "";
  return { mark, query: query.toLowerCase(), start: text.length - query.length - 1 };
}

/** "Ask @Priya Shah" as Relay keeps it: "Ask @[Priya Shah](user_1)". Longer names first, so "Priya" inside "Priya Shah" stays whole. */
export function withMentions(text: string, people: Map<string, string>): string {
  const names = [...people.keys()].sort((a, b) => b.length - a.length);
  let out = "";
  let i = 0;
  while (i < text.length) {
    const name = text[i] === "@" ? names.find((n) => text.startsWith(n, i + 1)) : undefined;
    if (name) {
      out += `@[${name}](${people.get(name)})`;
      i += name.length + 1;
    } else out += text[i++];
  }
  return out;
}
