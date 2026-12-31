export type ServerEvent = { type: string; data: string; id: string };

/**
 * Reads Server-Sent Events from the pieces a connection delivers, which can end anywhere: in the middle of a
 * line, or of a letter. Only whole lines are turned into text, and an event counts at the empty line after it.
 */
export function createEventReader(onEvent: (event: ServerEvent) => void): (piece: Uint8Array) => void {
  const NEW_LINE = 10;
  const decoder = new TextDecoder();
  let rest = new Uint8Array(0);
  let type = "";
  let data: string[] = [];
  let id = "";

  function line(text: string) {
    if (!text) {
      if (data.length) onEvent({ type: type || "message", data: data.join("\n"), id });
      type = "";
      data = [];
      return;
    }
    const colon = text.indexOf(":");
    if (colon === 0) return; // A comment.
    const field = colon < 0 ? text : text.slice(0, colon);
    const value = colon < 0 ? "" : text.slice(colon + 1).replace(/^ /, "");
    if (field === "event") type = value;
    else if (field === "data") data.push(value);
    else if (field === "id") id = value;
  }

  return (piece) => {
    const all = new Uint8Array(rest.length + piece.length);
    all.set(rest);
    all.set(piece, rest.length);
    const end = all.lastIndexOf(NEW_LINE) + 1;
    rest = all.slice(end);
    if (!end) return;
    const lines = decoder.decode(all.slice(0, end)).split("\n");
    lines.pop(); // What follows the last line break: nothing.
    for (const l of lines) line(l.endsWith("\r") ? l.slice(0, -1) : l);
  };
}
