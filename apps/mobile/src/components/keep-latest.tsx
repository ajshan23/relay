import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import type { Chat } from "@/lib/chat-cache";
import { chatQuery, messagesQuery, refreshNewest, useChats } from "@/lib/inbox";
import { toFetch } from "@/lib/kept-chats";
import { useOffline } from "@/lib/live";
import { useBranch } from "@/lib/me";

/** As many as somebody looks at first. The others are kept once they were opened. */
const MOST = 15;

/**
 * Loads the newest open chats one after another while nothing else is going on, so they open at once and are there
 * without a signal. Looking at a chat this way doesn't mark it read.
 */
export function KeepLatest() {
  const qc = useQueryClient();
  const branch = useBranch().branch?.id ?? "";
  const offline = useOffline();
  const first = useChats({ branch, view: "open", q: "" }).data?.pages[0]?.conversations;
  const rows = useMemo(() => (first ?? []).map(({ id, activityAt }) => ({ id, activityAt })), [first]);
  useEffect(() => {
    if (offline || !rows.length) return;
    let here = true;
    const last = (id: string) =>
      qc.getQueryData<Chat>(messagesQuery(id).queryKey)?.pages[0]?.messages.findLast((m) => !m.pending)
        ?.sentAt ?? null;
    const timer = setTimeout(async () => {
      for (const { id, have } of toFetch(rows, last, MOST)) {
        if (!here) return;
        if (have) await refreshNewest(qc, id);
        else
          await Promise.all([
            qc.prefetchInfiniteQuery({ ...messagesQuery(id), retry: false }),
            qc.prefetchQuery({ ...chatQuery(id), retry: false }),
          ]);
      }
    }, 2_500);
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [qc, rows, offline]);
  return null;
}
