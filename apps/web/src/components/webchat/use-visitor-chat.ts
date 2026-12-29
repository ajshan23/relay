"use client";

import type { WebchatMessage, WebchatOpen } from "@relay/core/webchat";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/*
 * A visitor's chat: opening it, sending, and staying up to date. In a frame on a business's website, the
 * website keeps the visitor's pass for us (browsers forget a frame's own storage), handed over with
 * postMessage; on its own page, from a link, this page keeps it.
 */

/** A message on its way: shown at once, until it comes back from the server. */
export type Outgoing = {
  clientId: string;
  text?: string;
  file?: File;
  tap?: { messageId: string; optionId: string };
  about?: Partial<Record<Detail, string>>;
  at: string;
  state: "sending" | "sent" | "failed";
  problem?: string;
};
export type Detail = "name" | "email" | "phone";
type Page = { url: string; title: string | null };
type State = "loading" | "ready" | "off" | "offline";

const TYPING_MS = 25_000;
const id = () => `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 13)}`;

class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly field?: Detail,
  ) {
    super(message);
  }
}

export function useVisitorChat() {
  const [state, setState] = useState<State>("loading");
  const [chat, setChat] = useState<WebchatOpen | null>(null);
  const [messages, setMessages] = useState<WebchatMessage[]>([]);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [typing, setTyping] = useState(false);
  const [problem, setProblem] = useState<{ field: Detail; text: string } | null>(null);
  const [framed, setFramed] = useState(false);
  const [shown, setShown] = useState(false);
  /** The newest message they had seen when the chat opened here, and since. */
  const [seen, setSeen] = useState<string | null>(null);

  const key = useRef("");
  const token = useRef("");
  const page = useRef<Page | null>(null);
  /** The website around us, once it has said who it is. */
  const site = useRef<string | null>(null);

  const call = useCallback(
    async <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
      const form = init.body instanceof FormData;
      const res = await fetch(`/api/webchat${path}`, {
        method: init.method ?? "GET",
        credentials: "omit",
        headers: {
          authorization: `Bearer ${token.current}`,
          "x-relay-chat": key.current,
          ...(init.body && !form ? { "content-type": "application/json" } : {}),
        },
        body: form ? (init.body as FormData) : init.body ? JSON.stringify(init.body) : undefined,
      });
      if (res.status === 204) return undefined as T;
      const body = (await res.json().catch(() => null)) as { message?: string; field?: Detail } | null;
      if (!res.ok)
        throw new Refused(res.status, body?.message ?? "That didn't work. Try again.", body?.field);
      return body as T;
    },
    [],
  );

  const tell = useCallback((message: Record<string, unknown>) => {
    if (site.current) window.parent.postMessage({ relayChat: 1, ...message }, site.current);
  }, []);
  const remember = useCallback(
    (what: { token?: string; seen?: string; started?: boolean }) => {
      if (site.current) return tell({ type: "save", ...what });
      try {
        const now = JSON.parse(localStorage.getItem(`relay-chat:${key.current}`) ?? "{}") as object;
        localStorage.setItem(`relay-chat:${key.current}`, JSON.stringify({ ...now, ...what }));
      } catch {
        // Storage is off: the chat lasts as long as the page.
      }
    },
    [tell],
  );

  const take = useCallback((thread: { messages: WebchatMessage[]; seenId: string | null }) => {
    setMessages((now) => {
      const all = new Map(now.map((m) => [m.id, m]));
      for (const m of thread.messages) all.set(m.id, m);
      return [...all.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    });
    const arrived = new Set(thread.messages.map((m) => m.clientId));
    setOutgoing((now) =>
      now.some((o) => arrived.has(o.clientId)) ? now.filter((o) => !arrived.has(o.clientId)) : now,
    );
    setChat((now) => (now && now.seenId !== thread.seenId ? { ...now, seenId: thread.seenId } : now));
  }, []);

  const open = useCallback(
    async (saved: { token?: string | null; seen?: string | null }) => {
      setState("loading");
      try {
        const got = await call<WebchatOpen>("/open", {
          method: "POST",
          body: { key: key.current, token: saved.token ?? null, site: site.current },
        });
        token.current = got.token;
        remember({ token: got.token, ...(got.messages.length ? { started: true } : {}) });
        setChat(got);
        setMessages(got.messages);
        // Somebody who never told us what they saw has seen what's there.
        setSeen(saved.seen ?? got.messages.at(-1)?.id ?? null);
        setState("ready");
      } catch (err) {
        setState(err instanceof Refused && err.status === 404 ? "off" : "offline");
      }
    },
    [call, remember],
  );
  const again = useRef<() => void>(() => {});

  // Who we're for, and the visitor's pass: from the website around us, or our own storage.
  useEffect(() => {
    key.current = window.location.hash.slice(1);
    const inFrame = window.parent !== window;
    setFramed(inFrame);
    if (!inFrame) {
      let saved: { token?: string; seen?: string } = {};
      try {
        saved = JSON.parse(localStorage.getItem(`relay-chat:${key.current}`) ?? "{}");
      } catch {}
      setShown(true);
      again.current = () => void open(saved);
      void open(saved);
      return;
    }
    const onMessage = (e: MessageEvent) => {
      const m = e.data as {
        relayChat?: number;
        type?: string;
        token?: string | null;
        seen?: string | null;
        shown?: boolean;
        page?: Page;
      } | null;
      if (e.source !== window.parent || m?.relayChat !== 1) return;
      if (m.type === "start") {
        // The browser fills in the origin: a website can't pretend to be another one.
        if (site.current) return;
        site.current = e.origin;
        page.current = m.page ?? null;
        setShown(!!m.shown);
        again.current = () => void open({ token: m.token, seen: m.seen });
        void open({ token: m.token, seen: m.seen });
      } else if (e.origin === site.current && m.type === "shown") {
        page.current = m.page ?? page.current;
        setShown(!!m.shown);
      }
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ relayChat: 1, type: "ready" }, "*");
    return () => window.removeEventListener("message", onMessage);
  }, [open]);

  // ---------------------------------------------------------------- staying up to date

  const loading = useRef<Promise<void> | null>(null);
  const stale = useRef(false);
  /** Loads the newest messages; asked again meanwhile, once more after that. */
  const refresh = useCallback(() => {
    if (loading.current) {
      stale.current = true;
      return loading.current;
    }
    const run = async () => {
      do {
        stale.current = false;
        take(await call<{ messages: WebchatMessage[]; seenId: string | null }>("/messages"));
      } while (stale.current);
    };
    loading.current = run()
      .catch(() => undefined)
      .finally(() => {
        loading.current = null;
      });
    return loading.current;
  }, [call, take]);

  /** They have a chat, or are starting one: only then is there anything to listen for. */
  const started = messages.length > 0 || outgoing.length > 0;
  useEffect(() => {
    if (state !== "ready" || !started) return;
    let stop = new AbortController();
    let over = false;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let typingEnds: ReturnType<typeof setTimeout> | undefined;

    const on: Record<string, () => void> = {
      ready: () => {
        tries = 0;
        void refresh();
      },
      message: () => {
        setTyping(false);
        void refresh();
      },
      typing: () => {
        setTyping(true);
        clearTimeout(typingEnds);
        typingEnds = setTimeout(() => setTyping(false), TYPING_MS);
        void refresh();
      },
      read: () => void refresh(),
    };
    async function listen() {
      stop = new AbortController();
      const { signal } = stop;
      try {
        const res = await fetch("/api/events/visitor", {
          credentials: "omit",
          headers: { authorization: `Bearer ${token.current}`, "x-relay-chat": key.current },
          signal,
        });
        if (res.status === 404) return; // Switched off.
        if (!res.ok || !res.body) throw new Error("no stream");
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        for (let text = ""; ; ) {
          const { value, done } = await reader.read();
          if (done) break;
          text += value;
          const parts = text.split("\n\n");
          text = parts.pop() ?? "";
          for (const part of parts) on[/^event: (\w+)/m.exec(part)?.[1] ?? ""]?.();
        }
      } catch {
        // Back in a moment.
      }
      if (over || signal.aborted) return;
      timer = setTimeout(listen, Math.min(30_000, 1000 * 2 ** tries++) * (0.7 + Math.random() * 0.6));
    }
    // A tab left in the background for a while lets its connection go, and catches up when it's back.
    let away: ReturnType<typeof setTimeout> | undefined;
    const onVisible = () => {
      clearTimeout(away);
      if (document.hidden) away = setTimeout(() => stop.abort(), 5 * 60_000);
      else if (stop.signal.aborted) void listen();
    };
    document.addEventListener("visibilitychange", onVisible);
    void listen();
    return () => {
      over = true;
      stop.abort();
      for (const t of [timer, typingEnds, away]) clearTimeout(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [state, started, refresh]);

  // What they haven't seen: a number on the button, and "read" for the team once they look.
  const theirs = useMemo(() => messages.filter((m) => m.from === "business"), [messages]);
  const newest = theirs.at(-1)?.id ?? null;
  const unread = useMemo(() => {
    const at = seen ? messages.findIndex((m) => m.id === seen) : -1;
    return messages.slice(at + 1).filter((m) => m.from === "business").length;
  }, [messages, seen]);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    on();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (state !== "ready" || !newest || !shown || !visible || told.current === newest) return;
    told.current = newest;
    setSeen(newest);
    remember({ seen: newest });
    void call("/seen", { method: "POST", body: { id: newest } }).catch(() => undefined);
  }, [state, newest, shown, visible, call, remember]);
  useEffect(() => {
    if (state === "ready") tell({ type: "unread", count: shown ? 0 : unread });
  }, [state, unread, shown, tell]);

  // ---------------------------------------------------------------- sending

  const deliver = useCallback(
    async (o: Outgoing) => {
      const change = (c: Partial<Outgoing>) =>
        setOutgoing((now) => now.map((x) => (x.clientId === o.clientId ? { ...x, ...c } : x)));
      try {
        let file: string | undefined;
        if (o.file) {
          const form = new FormData();
          form.set("file", o.file);
          file = (await call<{ file: string }>("/files", { method: "POST", body: form })).file;
        }
        await call("/messages", {
          method: "POST",
          body: {
            id: o.clientId,
            ...(o.tap ? { tap: o.tap } : o.text ? { text: o.text } : {}),
            ...(file ? { file } : {}),
            ...(o.about ? { about: o.about } : {}),
            ...(page.current ? { page: page.current } : {}),
          },
        });
        change({ state: "sent" });
        remember({ started: true });
        setChat((now) => (now?.ask ? { ...now, ask: null } : now));
        // The server has it; this swaps ours for its own copy.
        setTimeout(() => void refresh(), 2_000);
      } catch (err) {
        if (err instanceof Refused && err.field) {
          // Something in the details to put right: back to the form, with what they wrote.
          setOutgoing((now) => now.filter((x) => x.clientId !== o.clientId));
          setProblem({ field: err.field, text: err.message });
          return;
        }
        change({
          state: "failed",
          problem: err instanceof Refused ? err.message : "Not sent. Check your connection.",
        });
      }
    },
    [call, refresh, remember],
  );

  // A second message can follow before the first has made their chat: the details go along with it too.
  const details = useRef<Outgoing["about"]>(undefined);
  const send = useCallback(
    (what: Pick<Outgoing, "text" | "file" | "tap" | "about">) => {
      setProblem(null);
      details.current = what.about ?? details.current;
      const o: Outgoing = {
        ...what,
        about: details.current,
        clientId: id(),
        at: new Date().toISOString(),
        state: "sending",
      };
      setOutgoing((now) => [...now, o]);
      void deliver(o);
    },
    [deliver],
  );
  const retry = useCallback(
    (clientId: string) => {
      const o = outgoing.find((x) => x.clientId === clientId);
      if (!o) return;
      setOutgoing((now) => now.map((x) => (x.clientId === clientId ? { ...x, state: "sending" } : x)));
      void deliver(o);
    },
    [deliver, outgoing],
  );

  const [more, setMore] = useState<"idle" | "loading" | "done">("idle");
  const earlier = useCallback(async () => {
    const first = messages[0];
    if (!first) return;
    setMore("loading");
    try {
      const got = await call<{ messages: WebchatMessage[]; more: boolean; seenId: string | null }>(
        `/messages?before=${first.id}`,
      );
      take(got);
      setMore(got.more ? "idle" : "done");
    } catch {
      setMore("idle");
    }
  }, [call, messages, take]);

  return {
    state,
    chat,
    messages,
    outgoing,
    typing,
    problem,
    framed,
    shown,
    send,
    retry,
    earlier: chat?.more && more !== "done" ? { load: earlier, loading: more === "loading" } : null,
    open: () => again.current(),
    close: () => tell({ type: "close" }),
  };
}

export type VisitorChatState = ReturnType<typeof useVisitorChat>;
