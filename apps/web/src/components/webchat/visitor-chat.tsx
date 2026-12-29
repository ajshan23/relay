"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { ChatWindow } from "./chat-window";
import { useVisitorChat } from "./use-visitor-chat";

/** /chat#<key>: a business's website chat, in the frame its button opens or on a page of its own. */
export function VisitorChat() {
  const c = useVisitorChat();
  if (c.state === "off" || c.state === "offline")
    return (
      <div className="relative flex h-dvh items-center justify-center p-6">
        <EmptyState
          icon={<Icon name={c.state === "off" ? "message" : "alert"} />}
          title={c.state === "off" ? "This chat isn't available right now" : "Couldn't open the chat"}
          description={c.state === "off" ? "Please try again later." : "Check your connection and try again."}
          action={c.state === "off" ? null : <Button onClick={c.open}>Try again</Button>}
        />
        {c.framed ? (
          <Button
            size="icon"
            variant="ghost"
            className="absolute top-2 right-2"
            aria-label="Close the chat"
            onClick={c.close}
          >
            <Icon name="close" />
          </Button>
        ) : null}
      </div>
    );
  if (!c.chat)
    return (
      <div className="flex h-dvh flex-col gap-4 p-4" aria-busy>
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="flex-1" />
        <Skeleton className="h-10 w-full" />
      </div>
    );
  return (
    <main className="mx-auto h-dvh w-full max-w-2xl sm:border-x">
      <ChatWindow
        look={c.chat}
        messages={c.messages}
        outgoing={c.outgoing}
        typing={c.typing}
        seenId={c.chat.seenId}
        problem={c.problem}
        earlier={c.earlier}
        onSend={c.send}
        onRetry={c.retry}
        onClose={c.framed ? c.close : undefined}
        focused={c.shown}
      />
    </main>
  );
}
