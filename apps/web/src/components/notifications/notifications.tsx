"use client";

import { messagePreview } from "@relay/core/inbox";
import { notify } from "@relay/ui/components/toast";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { previewLine } from "@/components/inbox/format";
import { useCounts } from "@/components/inbox/queries";
import type { ConversationDetail, MessagePage } from "@/components/inbox/types";
import { useBranch } from "@/components/shell/branch-context";
import { api } from "@/lib/api";
import { canNotify, notifySettings } from "./settings";
import { chime, prepareSound } from "./sound";

/*
 * A browser notification when the team has something to look at (a customer wrote and nobody else
 * answers, or the AI agent handed over), while Relay is open in any tab. The server decides who hears
 * about it: people who can see the chat, and only its assignee when it has one. Of a person's tabs one
 * shows it; none does when they're looking at that chat already.
 */

/** Sent by live.tsx for each "team.needed" update. */
export const TEAM_EVENT = "relay:team-needed";
export type TeamNeeded = { conversationId: string; messageId: string | null };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** True in one of this browser's tabs: the first to ask for this message holds it for a few seconds. */
function claim(e: TeamNeeded): Promise<boolean> {
  return new Promise((resolve) => {
    if (!navigator.locks) return resolve(true);
    navigator.locks
      .request(
        `relay-notify:${e.conversationId}:${e.messageId ?? "handoff"}`,
        { ifAvailable: true },
        (lock) => {
          resolve(!!lock);
          return lock ? wait(5_000) : undefined;
        },
      )
      .catch(() => resolve(true));
  });
}

async function words(e: TeamNeeded): Promise<{ title: string; body: string } | null> {
  try {
    const [detail, page] = await Promise.all([
      api<ConversationDetail>(`/conversations/${e.conversationId}`),
      e.messageId ? api<MessagePage>(`/conversations/${e.conversationId}/messages`) : null,
    ]);
    const { title, kind } = detail.conversation;
    if (!e.messageId) return { title, body: "Your AI agent handed this chat to the team." };
    const m = page?.messages.find((x) => x.id === e.messageId);
    if (!m) return { title, body: "New message" };
    return { title, body: previewLine(messagePreview(m.type, m.content, "inbound", m.sender.name), kind) };
  } catch {
    return null; // Signed out, or the chat isn't theirs to see any more.
  }
}

export function Notifications() {
  const router = useRouter();
  useUnreadInTitle();

  useEffect(() => {
    window.addEventListener("pointerdown", prepareSound);
    window.addEventListener("keydown", prepareSound);
    return () => {
      window.removeEventListener("pointerdown", prepareSound);
      window.removeEventListener("keydown", prepareSound);
    };
  }, []);

  useEffect(() => {
    const onNeeded = async (raw: Event) => {
      const e = (raw as CustomEvent<TeamNeeded>).detail;
      const { on, sound } = notifySettings();
      if (!on || !canNotify() || Notification.permission !== "granted") return;
      const looking = document.visibilityState === "visible" && document.hasFocus();
      const inInbox = window.location.pathname.startsWith("/conversations");
      const thisChat = inInbox && new URLSearchParams(window.location.search).get("c") === e.conversationId;
      // The tab somebody is looking at answers first, so the others stay quiet.
      if (!looking) await wait(300);
      if (!(await claim(e)) || (looking && thisChat)) return;
      const said = await words(e);
      if (!said) return;
      const chimed = sound && chime();
      const open = () => router.push(`/conversations?c=${encodeURIComponent(e.conversationId)}`);
      if (looking) {
        // In the inbox the list shows it already.
        if (!inInbox)
          notify.info(said.title, { description: said.body, action: { label: "Open", onClick: open } });
        return;
      }
      const popup = new Notification(said.title, {
        body: said.body,
        icon: "/apple-icon.png",
        // A chat's newer message takes the place of its older one.
        tag: `relay:${e.conversationId}`,
        // The computer's own sound only when our chime should have played and couldn't.
        silent: !sound || chimed,
      });
      popup.onclick = () => {
        window.focus();
        open();
        popup.close();
      };
    };
    window.addEventListener(TEAM_EVENT, onNeeded);
    return () => window.removeEventListener(TEAM_EVENT, onNeeded);
  }, [router]);

  return null;
}

/** "(3) Inbox · Relay": unread chats of this branch in the tab's title, on every page. */
function useUnreadInTitle() {
  const { branch } = useBranch();
  const unread = useCounts(branch.id).data?.unread ?? 0;
  useEffect(() => {
    const bare = () => document.title.replace(/^\(\d+\+?\) /, "");
    const apply = () => {
      const title = unread ? `(${unread > 99 ? "99+" : unread}) ${bare()}` : bare();
      if (document.title !== title) document.title = title;
    };
    apply();
    // Every page sets its own title when it opens.
    const watch = new MutationObserver(apply);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => {
      watch.disconnect();
      document.title = bare();
    };
  }, [unread]);
}
