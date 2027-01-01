import type { ConversationRow, Message, Upload } from "@relay/core/inbox-types";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { withoutMarks } from "./formatted-text";
import { keys, refreshNewest } from "./inbox";
import { filesIn, wordsOf } from "./message-words";

/** As many chats at once as WhatsApp allows. */
export const MOST_CHATS = 5;

/** Whether anything can be sent in this chat now: WhatsApp closes it a day after the customer last wrote. */
export const takesMessages = (c: ConversationRow) =>
  c.windowOpen && (c.kind === "direct" || c.groupStatus === "active");

/**
 * Sends a message on to another chat: its words, and its files without loading them to the phone. The files
 * are made ready first, so when that chat can't take one of them, nothing goes out.
 */
export function useForward() {
  const qc = useQueryClient();
  return async (m: Message, to: ConversationRow) => {
    const files: Upload[] = [];
    for (const { id } of filesIn(m)) {
      const json = { messageId: m.id, conversationId: to.id, attachmentId: id };
      files.push((await api<{ upload: Upload }>("/uploads/copy", { method: "POST", json })).upload);
    }
    const text = wordsOf(m) ?? undefined;
    const post = (path: string, json: object) =>
      api(`/conversations/${to.id}/${path}`, { method: "POST", json });
    const sendFile = (f: Upload, text?: string) =>
      post("messages", { text, uploadId: f.id, voice: f.voice || undefined, forwarded: true });
    const [first, ...more] = files;
    if (to.channelType === "email")
      await post("emails", {
        // WhatsApp's marks for bold and the like mean nothing in an email.
        text: text && m.type !== "email" ? withoutMarks(text) : text,
        uploadIds: first ? files.map((f) => f.id) : undefined,
        forwarded: true,
      });
    else if (first && m.type !== "email") await sendFile(first, text);
    else {
      // An email's words are too long for under a picture: they go first, and each file after them.
      if (text) await post("messages", { text, forwarded: true });
      for (const f of first ? [first, ...more] : []) await sendFile(f);
    }
    void refreshNewest(qc, to.id);
    void qc.invalidateQueries({ queryKey: keys.lists() });
  };
}
