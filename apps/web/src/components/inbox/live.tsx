"use client";

import { notify } from "@relay/ui/components/toast";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { CALL_EVENT } from "@/components/calls/calls";
import { TEAM_EVENT } from "@/components/notifications/notifications";
import { useBranch } from "@/components/shell/branch-context";
import { tellTemplateMoved } from "@/components/templates/purpose-news";
import { useMe } from "@/lib/me";
import { connectLive } from "./live-connection";
import { applyPresence } from "./presence";
import { applyTick, keys, refreshNewest } from "./queries";
import type { MessageStatus } from "./types";

/*
 * Data for the signed-in app, plus live updates from /api/events.
 * Events are hints ("conversation X changed"); this refreshes the matching queries, a few at a time,
 * so a burst of webhooks causes one refetch, not fifty. After a short time away the server sends what was
 * missed; after a longer one everything is refreshed. The stream carries only the selected branch's
 * events, reconnects when the branch changes, and is shared by the person's tabs (live-connection.ts).
 * A delivery receipt carries the new ticks and changes just that message, with no request at all.
 */

type Hint = {
  type: string;
  conversationId: string;
  messageId?: string;
  userId?: string;
  tick?: { status: MessageStatus; deliveredAt: string | null; readAt: string | null };
};

const COUNTS_EVERY_MS = 2_000;

/** Rendered inside BranchProvider (see the app layout). */
export function LiveUpdates() {
  const qc = useQueryClient();
  const branchId = useBranch().branch.id;
  const personId = useMe().me.user.id;
  useEffect(() => {
    if (!branchId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = new Set<string>();
    /** Messages a "message.updated" named, per conversation (to check they were refreshed). */
    const changedMessages = new Map<string, string[]>();
    const lists = { stale: false };
    let countsTimer: ReturnType<typeof setTimeout> | undefined;
    let countsAt = 0;

    // The counts look at every open chat, so a busy inbox asks for them at most every 2 s: at once
    // after a quiet moment, then once more at the end of a burst.
    const refreshCounts = () => {
      if (countsTimer) return;
      const wait = Math.max(0, countsAt + COUNTS_EVERY_MS - Date.now());
      countsTimer = setTimeout(() => {
        countsTimer = undefined;
        countsAt = Date.now();
        void qc.invalidateQueries({ queryKey: ["inbox", "counts"] });
        void qc.invalidateQueries({ queryKey: ["inbox", "today"] });
      }, wait);
    };

    const flush = () => {
      timer = undefined;
      if (lists.stale) {
        lists.stale = false;
        void qc.invalidateQueries({ queryKey: keys.lists() });
        refreshCounts();
      }
      for (const id of changed) {
        // The open chat: only its newest messages are fetched and merged in (one small request).
        void refreshNewest(qc, id, changedMessages.get(id));
        void qc.invalidateQueries({ queryKey: keys.detail(id) });
        // The "automation is running" bar over the chat (an automation can start or end any time).
        void qc.invalidateQueries({ queryKey: ["automations", branchId, "chat", id] });
      }
      changed.clear();
      changedMessages.clear();
    };
    const schedule = () => {
      // Short enough to feel instant, long enough that a burst of webhooks makes one refresh.
      timer ??= setTimeout(flush, 50);
    };

    const onHint = (hint: Hint) => {
      if (hint.tick && hint.messageId && applyTick(qc, hint.conversationId, hint.messageId, hint.tick))
        return;
      if (hint.type !== "conversation.read") changed.add(hint.conversationId);
      if (hint.messageId)
        changedMessages.set(hint.conversationId, [
          ...(changedMessages.get(hint.conversationId) ?? []),
          hint.messageId,
        ]);
      if (hint.type !== "message.updated") lists.stale = true;
      schedule();
    };

    /** Someone @mentioned you in a note (the stream only sends you your own). */
    const onMention = (m: { conversationId: string; byName: string }) => {
      refreshCounts();
      void qc.invalidateQueries({ queryKey: keys.lists() });
      notify.info(`${m.byName} mentioned you in a note`, {
        action: {
          label: "Open",
          onClick: () => {
            window.location.href = `/conversations?view=mentions&c=${encodeURIComponent(m.conversationId)}`;
          },
        },
      });
    };

    const disconnect = connectLive({
      person: personId,
      branchId,
      onMissed: () => void qc.invalidateQueries({ queryKey: keys.all }),
      onEvent: (type, data) => {
        try {
          const event = JSON.parse(data);
          if (type === "template.updated") {
            void qc.invalidateQueries({ queryKey: ["templates"] });
            if (event.moved) void tellTemplateMoved(qc, event.templateId);
          } else if (type === "mention") onMention(event);
          // A chat needs somebody on the team: components/notifications shows it.
          else if (type === "team.needed")
            window.dispatchEvent(new CustomEvent(TEAM_EVENT, { detail: event }));
          // A voice call rang, was picked up or ended: the call overlay (components/calls) takes it.
          else if (type === "call.updated")
            window.dispatchEvent(new CustomEvent(CALL_EVENT, { detail: event }));
          // Teammates viewing or typing: shown in the open conversation only, never a refetch.
          else if (type === "presence") applyPresence(event);
          else onHint(event as Hint);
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
  }, [qc, branchId, personId]);
  return null;
}

export function DataProvider({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: 1 },
        },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
