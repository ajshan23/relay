"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { PageHeader } from "@relay/ui/components/page-header";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { useSearchParams } from "next/navigation";
import { FirstStep } from "@/components/start/first-step";
import { PurposeNews } from "@/components/templates/purpose-news";
import { ApiError } from "@/lib/api";
import { useMe } from "@/lib/me";
import { ChatList } from "./chat-lists";
import { DigestView } from "./digest";
import { Everything } from "./everything";
import { useToday } from "./queries";

/*
 * /today: the home screen. Everything (the overview), the three live lists, and Look back (yesterday,
 * this week). One branch at a time; it refreshes as chats change.
 */

const views: Record<string, { title: string; description: string }> = {
  everything: {
    title: "",
    description: "What needs you today, what the AI agent is handling, and what's done.",
  },
  "waiting-for-you": {
    title: "Waiting for you",
    description: "Customers waiting for a person, the longest first. Open one to reply.",
  },
  "mira-is-handling": {
    title: "Mira is handling",
    description: "Chats your AI agent is answering right now. Take over any time.",
  },
  handled: { title: "Handled today", description: "Chats the AI agent finished and chats closed today." },
  yesterday: { title: "Yesterday", description: "How yesterday went, against the day before." },
  "this-week": { title: "This week", description: "This week so far, against the same days last week." },
};

function greeting(name: string | null | undefined, hour = new Date().getHours()) {
  const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

export function TodayPage() {
  const params = useSearchParams();
  const raw = params.get("view") ?? "everything";
  const view = raw in views ? raw : "everything";
  const { me } = useMe();
  const meta = views[view] ?? views.everything;
  const live = view !== "yesterday" && view !== "this-week";
  const q = useToday();

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pt-6 pb-16 sm:px-8">
      <PageHeader
        title={view === "everything" ? greeting(me.user.name) : (meta?.title ?? "Today")}
        description={meta?.description}
      />
      {view === "everything" ? <FirstStep /> : null}
      {view === "everything" ? <PurposeNews /> : null}
      {view === "yesterday" ? <DigestView period="yesterday" /> : null}
      {view === "this-week" ? <DigestView period="week" /> : null}
      {live ? (
        q.isError ? (
          <EmptyState
            icon={<Icon name="alert" />}
            title="Couldn't load today"
            description={
              q.error instanceof ApiError ? q.error.message : "Check your connection and try again."
            }
            action={<Button onClick={() => q.refetch()}>Try again</Button>}
          />
        ) : !q.data ? (
          <div className="flex flex-col gap-6" aria-busy>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
              {Array.from({ length: 5 }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
                <Skeleton key={i} className="h-28" />
              ))}
            </div>
            <Skeleton className="h-72 w-full" />
          </div>
        ) : view === "waiting-for-you" ? (
          <ChatList chats={q.data.waiting} kind="waiting" />
        ) : view === "mira-is-handling" ? (
          <ChatList chats={q.data.handling} kind="handling" />
        ) : view === "handled" ? (
          <ChatList chats={q.data.handled} kind="handled" />
        ) : (
          <Everything data={q.data} />
        )
      ) : null}
    </div>
  );
}
