import type { MessageStatus } from "@relay/core/inbox-types";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { callNews } from "./calls";
import { applyTick, keys, refreshNewest } from "./inbox";
import { connectLive, type LiveState } from "./live-connection";
import { useBranch } from "./me";

/*
 * Keeps the inbox current. Live updates are hints ("chat X changed"); this refreshes what they're about, a few
 * at a time, so a burst makes one request and not fifty. The same rules as the web's inbox/live.tsx.
 */

type Hint = {
  type: string;
  conversationId: string;
  messageId?: string;
  tick?: { status: MessageStatus; deliveredAt: string | null; readAt: string | null };
};

const COUNTS_EVERY_MS = 2_000;
/** Without a live connection, look for news this often. */
const POLL_MS = 30_000;
/** A blip isn't worth a word: only this long without a connection is shown. */
const SAY_AFTER_MS = 4_000;

const OfflineContext = createContext(false);

/** No connection to Relay for a few seconds now. */
export const useOffline = () => useContext(OfflineContext);

export function LiveUpdates({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const branchId = useBranch().branch?.id;
  const [state, setState] = useState<LiveState>("connecting");
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (state === "live") return setOffline(false);
    const say = setTimeout(() => setOffline(true), SAY_AFTER_MS);
    const poll = setInterval(() => void qc.invalidateQueries({ queryKey: keys.all }), POLL_MS);
    return () => {
      clearTimeout(say);
      clearInterval(poll);
    };
  }, [state, qc]);

  useEffect(() => {
    if (!branchId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let countsTimer: ReturnType<typeof setTimeout> | undefined;
    let countsAt = 0;
    let listsStale = false;
    /** Chats that changed, each with the messages an update named. */
    const changed = new Map<string, string[]>();

    // Counting looks at every open chat, so a busy inbox asks at most every 2 s.
    const refreshCounts = () => {
      countsTimer ??= setTimeout(
        () => {
          countsTimer = undefined;
          countsAt = Date.now();
          void qc.invalidateQueries({ queryKey: keys.counts(branchId) });
          void qc.invalidateQueries({ queryKey: keys.badge() });
          void qc.invalidateQueries({ queryKey: keys.today(branchId) });
        },
        Math.max(0, countsAt + COUNTS_EVERY_MS - Date.now()),
      );
    };
    const flush = () => {
      timer = undefined;
      if (listsStale) {
        listsStale = false;
        void qc.invalidateQueries({ queryKey: keys.lists() });
        refreshCounts();
      }
      for (const [id, messageIds] of changed) {
        void refreshNewest(qc, id, messageIds);
        void qc.invalidateQueries({ queryKey: keys.chat(id) });
        void qc.invalidateQueries({ queryKey: keys.handler(id) });
        void qc.invalidateQueries({ queryKey: keys.planned(id) });
      }
      changed.clear();
    };

    const onHint = (hint: Hint) => {
      if (hint.tick && hint.messageId && applyTick(qc, hint.conversationId, hint.messageId, hint.tick))
        return;
      if (hint.type !== "conversation.read")
        changed.set(hint.conversationId, [
          ...(changed.get(hint.conversationId) ?? []),
          ...(hint.messageId ? [hint.messageId] : []),
        ]);
      if (hint.type !== "message.updated") listsStale = true;
      timer ??= setTimeout(flush, 50);
    };

    const disconnect = connectLive({
      branchId,
      onState: setState,
      onMissed: () => void qc.invalidateQueries({ queryKey: keys.all }),
      onEvent: (type, data) => {
        if (type === "call.updated") {
          void qc.invalidateQueries({ queryKey: keys.callLog(branchId, "").slice(0, 3) });
          return callNews(data);
        }
        if (type !== "conversation.updated" && type !== "message.updated" && type !== "conversation.read")
          return;
        try {
          onHint({ ...(JSON.parse(data) as Hint), type });
        } catch {
          // Ignore a malformed hint.
        }
      },
    });
    return () => {
      disconnect();
      clearTimeout(timer);
      clearTimeout(countsTimer);
    };
  }, [qc, branchId]);

  return <OfflineContext.Provider value={offline}>{children}</OfflineContext.Provider>;
}
