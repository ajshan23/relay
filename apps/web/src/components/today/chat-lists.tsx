"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Person } from "@relay/ui/components/person";
import { Panel } from "@relay/ui/components/section";
import { Tag } from "@relay/ui/components/tag";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Label } from "@relay/ui/ui/label";
import { Switch } from "@relay/ui/ui/switch";
import Link from "next/link";
import { useState } from "react";
import { useChatAutomationActions } from "@/components/automations/queries";
import { channelIcon } from "@/components/inbox/conversation-list";
import { previewLine } from "@/components/inbox/format";
import { useUpdateConversation } from "@/components/inbox/queries";
import { since } from "@/components/insights/format";
import { ApiError } from "@/lib/api";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";
import type { TodayChat } from "./queries";

/*
 * The chat lists on Today: who's waiting (longest first), what the AI agent is handling, and what got
 * handled today. Each row opens the chat; the quick action is the one that list needs.
 */

export const chatHref = (c: Pick<TodayChat, "id" | "status">) =>
  `/conversations?${c.status === "closed" ? "view=closed&" : ""}c=${encodeURIComponent(c.id)}`;

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function failed(err: unknown) {
  notify.error("That didn't work", {
    description: err instanceof ApiError ? err.message : "Check your connection.",
  });
}

function AssignToMe({ chat }: { chat: TodayChat }) {
  const update = useUpdateConversation(chat.id);
  const { me } = useMe();
  if (chat.assignee?.id === me.user.id) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={update.isPending}
      onClick={(e) => {
        e.preventDefault();
        update.mutate(
          { assignedUserId: me.user.id },
          { onSuccess: () => notify.success(`${chat.title} is yours`), onError: failed },
        );
      }}
    >
      <Icon name="user" size="sm" />
      Assign to me
    </Button>
  );
}

function TakeOver({ chat }: { chat: TodayChat }) {
  const { stop } = useChatAutomationActions(chat.id);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={stop.isPending}
      onClick={(e) => {
        e.preventDefault();
        stop.mutate(undefined, {
          onSuccess: () => notify.success(`You've taken over from ${chat.agentName ?? "the AI agent"}`),
          onError: failed,
        });
      }}
    >
      Take over
    </Button>
  );
}

/** One chat: who, what was said last, why it's here, and its quick action. */
export function ChatRow({ chat, kind }: { chat: TodayChat; kind: "waiting" | "handling" | "handled" }) {
  const { me } = useMe();
  const why =
    kind === "waiting"
      ? chat.handoffReason
        ? `${chat.agentName ?? "The AI agent"} handed over: ${chat.handoffReason}`
        : "Wrote last, no reply yet"
      : kind === "handling"
        ? `${chat.agentName ?? "AI agent"} is answering`
        : chat.status === "closed"
          ? "Closed"
          : `${chat.agentName ?? "The AI agent"} answered`;
  return (
    <li>
      <Link
        href={chatHref(chat)}
        className="flex flex-col gap-3 px-4 py-3 outline-none hover:bg-muted/60 focus-visible:bg-muted/60 sm:flex-row sm:items-center"
      >
        <span className="flex min-w-0 flex-1 items-start gap-3">
          <span className="relative shrink-0">
            <Person name={chat.title} size="lg" decorative />
            <span className="absolute -right-0.5 -bottom-0.5 inline-flex size-4 items-center justify-center rounded-full bg-card ring-2 ring-card">
              <Icon name={channelIcon(chat.channelType)} size="xs" className="text-muted-foreground" />
            </span>
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-sm font-medium">{chat.title}</span>
              <span
                className={cn(
                  "shrink-0 text-xs tabular-nums",
                  kind === "waiting" ? "font-medium text-warning" : "text-muted-foreground",
                )}
              >
                {kind === "waiting"
                  ? `Waiting ${since(chat.waitingSince)}`
                  : kind === "handled" && chat.closedAt
                    ? `${since(chat.closedAt)} ago`
                    : chat.lastAt
                      ? `${since(chat.lastAt)} ago`
                      : null}
              </span>
            </span>
            <span className="truncate text-sm text-muted-foreground">
              {previewLine(chat.preview, "direct", me.user.name)}
            </span>
            <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <Tag
                size="sm"
                tone={kind === "waiting" ? "warning" : kind === "handling" ? "ai" : "good"}
                icon={kind === "handling" ? "sparkles" : undefined}
                className="max-w-full min-w-0"
              >
                <span className="truncate" title={sentence(why)}>
                  {sentence(why)}
                </span>
              </Tag>
              <span className="truncate">{chat.channelName}</span>
              {chat.assignee ? (
                <span className="flex items-center gap-1">
                  ·{" "}
                  <Person name={chat.assignee.name ?? "?"} src={chat.assignee.image ?? undefined} size="xs" />
                  {chat.assignee.id === me.user.id ? "You" : chat.assignee.name}
                </span>
              ) : kind === "waiting" ? (
                <span>· Unassigned</span>
              ) : null}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2 pl-13 sm:pl-0">
          {kind === "waiting" ? <AssignToMe chat={chat} /> : null}
          {kind === "handling" ? <TakeOver chat={chat} /> : null}
        </span>
      </Link>
    </li>
  );
}

const empties = {
  waiting: {
    icon: "check" as const,
    title: "No one is waiting",
    description: "When a customer needs a person, or the AI agent hands a chat over, it shows up here.",
  },
  handling: {
    icon: "sparkles" as const,
    title: "The AI agent isn't answering any chats right now",
    description: "Chats it's answering show up here. Reply in one, or take over, to answer it yourself.",
  },
  handled: {
    icon: "inbox" as const,
    title: "Nothing handled yet today",
    description: "Chats the AI agent finished and chats closed today show up here.",
  },
};

/** A full list (the Waiting for you, Mira is handling and Handled views). */
export function ChatList({ chats, kind }: { chats: TodayChat[]; kind: "waiting" | "handling" | "handled" }) {
  const { me } = useMe();
  const [mine, setMine] = useState(false);
  const shown = mine ? chats.filter((c) => c.assignee?.id === me.user.id) : chats;
  return (
    <div className="flex flex-col gap-3">
      {kind === "waiting" && chats.length ? (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Label htmlFor="only-mine" className="font-normal text-muted-foreground">
            Only mine
          </Label>
          <Switch id="only-mine" checked={mine} onCheckedChange={setMine} />
        </div>
      ) : null}
      <Panel padding="none">
        {shown.length ? (
          <ul className="divide-y">
            {shown.map((c) => (
              <ChatRow key={c.id} chat={c} kind={kind} />
            ))}
          </ul>
        ) : mine ? (
          <EmptyState
            size="sm"
            icon={<Icon name="check" />}
            title="Nothing assigned to you is waiting"
            description="Turn off Only mine to see everyone's."
          />
        ) : (
          <EmptyState
            icon={<Icon name={empties[kind].icon} />}
            title={empties[kind].title}
            description={empties[kind].description}
          />
        )}
      </Panel>
    </div>
  );
}
