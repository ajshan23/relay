import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { forgetKept, readKept, writeKept } from "./kept";
import { choose, type Entry, usable } from "./kept-chats";

/** Keeps the newest chats on the phone, and brings them back when Relay starts, with a signal or without. */

/** Changes come in bursts; one write for all of them, and not too often: it packs up to thirty chats. */
const WRITE_MS = 20_000;
/** Kept in memory as long, or there would be nothing left to write. */
const MEMORY_MS = 24 * 3600_000;

const ours = (key: readonly unknown[]) =>
  key[0] === "me" ||
  (key[0] === "inbox" && ["list", "counts", "today", "chat", "messages"].includes(String(key[1])));

function keepUp(qc: QueryClient, user: string) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const write = () => {
    clearTimeout(timer);
    timer = undefined;
    const all = qc
      .getQueryCache()
      .getAll()
      .flatMap((q): Entry[] =>
        q.state.data !== undefined && ours(q.queryKey)
          ? [{ key: q.queryKey, data: q.state.data, at: q.state.dataUpdatedAt }]
          : [],
      );
    void writeKept(choose(all, user, Date.now()), () => !stopped).catch(() => undefined);
  };
  const off = qc.getQueryCache().subscribe((e) => {
    if (e.type === "updated" && e.action.type === "success" && ours(e.query.queryKey))
      timer ??= setTimeout(write, WRITE_MS);
  });
  // Put away: it may not come back.
  const sub = AppState.addEventListener("change", (s) => s === "background" && timer && write());
  return () => {
    stopped = true;
    clearTimeout(timer);
    off();
    sub.remove();
  };
}

/**
 * True once what was kept is back in place (or there is nothing), so the first screen has it from the start. For
 * nobody it's ready at once.
 */
export function useKeptInbox(qc: QueryClient, user: string | undefined): boolean {
  const [ready, setReady] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return;
    let here = true;
    let stop: (() => void) | undefined;
    for (const key of [["me"], ["inbox"]]) qc.setQueryDefaults(key, { gcTime: MEMORY_MS });
    void readKept().then((kept) => {
      if (!here) return;
      for (const e of usable(kept, user, Date.now()) ?? []) {
        // What came from Relay meanwhile is newer.
        if (qc.getQueryData(e.key) !== undefined) continue;
        qc.setQueryData(e.key, e.data, { updatedAt: e.at });
        // However short Relay was closed, it missed what happened: this is shown, and asked for again.
        void qc.invalidateQueries({ queryKey: e.key, exact: true, refetchType: "none" });
      }
      setReady(user);
      stop = keepUp(qc, user);
    });
    return () => {
      here = false;
      stop?.();
      void forgetKept().catch(() => undefined);
    };
  }, [qc, user]);
  return !user || ready === user;
}
