const EMOJI =
  /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D\p{Extended_Pictographic})*|\p{Regional_Indicator}{2}/gu;

/** One to three emoji and nothing else: shown large, without a bubble. */
export function onlyEmoji(text: string): boolean {
  const found = text.match(EMOJI);
  return !!found && found.length <= 3 && !text.replace(EMOJI, "").trim();
}
