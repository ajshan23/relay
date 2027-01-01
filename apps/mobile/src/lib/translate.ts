import { translatableText } from "@relay/core/inbox-format";
import type { Message } from "@relay/core/inbox-types";
import { type LanguageCode, languageName, languageOf } from "@relay/core/languages";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert } from "react-native";
import { api, errorText } from "./api";
import { type Chat, setTranslations } from "./chat-cache";
import { keys } from "./inbox";
import { storage, TRANSLATE_KEY } from "./storage";
import { type Kept, keepChat, lost, readChoice, toTranslate } from "./translate-rules";

/*
 * Reading a chat in another language. A chat that's being translated shows every customer's message in this person's
 * language under their own words, and turns a reply into the customer's before it goes. Which chats, and into what,
 * this phone remembers; the translations themselves are kept with the messages, for the whole team.
 */

const phoneLanguage = () => languageOf(Intl.DateTimeFormat().resolvedOptions().locale);

let choice = readChoice(storage.getItem(TRANSLATE_KEY), phoneLanguage());
const listeners = new Set<() => void>();
function keep(next: typeof choice) {
  choice = next;
  storage.setItem(TRANSLATE_KEY, JSON.stringify(next));
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** Somebody signed out. */
export const forgetTranslating = () => keep({ to: phoneLanguage(), chats: [] });

/** Into which language, and whether this chat is translated by itself. */
export function useTranslating(id: string) {
  const { to, chats } = useSyncExternalStore(
    subscribe,
    () => choice,
    () => choice,
  );
  return {
    to,
    on: chats.includes(id),
    /** Null turns it off for this chat. */
    set: (language: LanguageCode | null) =>
      keep({ to: language ?? to, chats: keepChat(chats, id, language !== null) }),
  };
}

const BATCH = 20;

/** The translations of a chat on screen: by itself while it's on, or one message that was asked for. */
export function useTranslations(id: string, messages: Message[]) {
  const qc = useQueryClient();
  const { to, on } = useTranslating(id);
  /** Asked for by hand. */
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  /** Asked for by itself already, so a failure isn't tried for ever. */
  const tried = useRef(new Set<string>());
  const got = useRef(new Map<string, Kept>());

  const fetch = async (ids: string[]) => {
    setBusy((was) => new Set([...was, ...ids]));
    try {
      const r = await api<{ translations: Record<string, Kept> }>(`/conversations/${id}/translate`, {
        method: "POST",
        json: { messageIds: ids, to },
      });
      for (const [x, one] of Object.entries(r.translations)) got.current.set(`${to}:${x}`, one);
      qc.setQueryData<Chat>(keys.messages(id), (c) => c && setTranslations(c, to, r.translations));
      return r.translations;
    } finally {
      setBusy((was) => new Set([...was].filter((x) => !ids.includes(x))));
    }
  };

  useEffect(() => {
    const back = lost(messages, to, got.current);
    if (Object.keys(back).length)
      qc.setQueryData<Chat>(keys.messages(id), (c) => c && setTranslations(c, to, back));
  }, [qc, id, messages, to]);

  /** It went wrong once: not again and again with every message. Turning it off and on tries again. */
  const [stopped, setStopped] = useState(false);
  useEffect(() => {
    if (!on) setStopped(false);
  }, [on]);
  const open = on && !stopped ? toTranslate(messages, to, tried.current, BATCH) : [];
  const next = open.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: whenever there are others to translate
  useEffect(() => {
    if (!open.length) return;
    for (const x of open) tried.current.add(`${to}:${x}`);
    fetch(open).catch((err) => {
      setStopped(true);
      tried.current.clear();
      Alert.alert("Not translated", errorText(err));
    });
  }, [next, to]);

  return {
    /** The language to show a message in, or nothing. */
    readIn: (m: Message) => (shown.has(m.id) || (on && m.direction === "inbound") ? to : undefined),
    isBusy: (m: Message) => busy.has(m.id),
    isShown: (m: Message) => shown.has(m.id),
    canTranslate: (m: Message) =>
      !m.pending && !(on && m.direction === "inbound") && !!translatableText(m.type, m.content),
    toggle: (m: Message) => {
      const showing = shown.has(m.id);
      setShown((was) => {
        const next = new Set(was);
        if (showing) next.delete(m.id);
        else next.add(m.id);
        return next;
      });
      if (showing || (m.content.translations as Record<string, Kept> | undefined)?.[to]) return;
      fetch([m.id]).catch((err) => {
        setShown((was) => new Set([...was].filter((x) => x !== m.id)));
        Alert.alert("Not translated", errorText(err));
      });
    },
  };
}

export type TranslatedReply = { text: string | null; language: string; sameNumbers: boolean };

/** A reply in the customer's language. It isn't sent by this. */
export const useTranslateReply = (id: string) =>
  useMutation({
    mutationFn: (text: string) =>
      api<TranslatedReply>(`/conversations/${id}/translate-reply`, { method: "POST", json: { text } }),
  });

export const nameOf = (code: string) => languageName(code) ?? code;
