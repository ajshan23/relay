/** Replies started and not sent, by chat, so leaving a chat for a moment loses nothing. Until the app closes. */
const drafts = new Map<string, string>();

export const draftOf = (chatId: string) => drafts.get(chatId) ?? "";

export function keepDraft(chatId: string, text: string) {
  if (text.trim()) drafts.set(chatId, text);
  else drafts.delete(chatId);
}

export const forgetDrafts = () => drafts.clear();
