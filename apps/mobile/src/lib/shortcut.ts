/** A shortcut as the server takes it: small letters, numbers, - and _, without spaces. In any script. */
export const shortcutOf = (typed: string) =>
  typed
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{M}\p{N}_-]/gu, "")
    .slice(0, 30);

/** "Opening hours" suggests "opening-hours". */
export const suggestShortcut = (title: string) => shortcutOf(title.trim()).replace(/^-+|-+$/g, "");
