/**
 * Fills {{…}} in JSON written by hand, so a value can never break out of its place: inside a string it is
 * escaped, a bare {{…}} becomes a whole JSON value. `pattern` must be global; its first group is the name.
 */
export function fillJson(
  text: string,
  pattern: RegExp,
  fill: (match: RegExpMatchArray, inString: boolean) => string,
): string {
  let out = "";
  let last = 0;
  let inString = false;
  for (const m of text.matchAll(pattern)) {
    const at = m.index ?? 0;
    // Whether this {{…}} sits inside a JSON string: count unescaped quotes since the last one.
    for (let i = last; i < at; i++) {
      if (text[i] === "\\") i++;
      else if (text[i] === '"') inString = !inString;
    }
    out += text.slice(last, at) + fill(m, inString);
    last = at + m[0].length;
  }
  return out + text.slice(last);
}

/** A value as it stands inside a JSON string (escaped, without the quotes). */
export const insideJsonString = (v: unknown) => JSON.stringify(v == null ? "" : String(v)).slice(1, -1);
