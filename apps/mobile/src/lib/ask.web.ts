/** `pnpm preview` only: a browser has its own box. */
export function ask(
  title: string,
  words: string | undefined,
  _: { yes: string; danger?: boolean },
  then: () => void,
) {
  if (window.confirm([title, words].filter(Boolean).join("\n\n"))) then();
}
