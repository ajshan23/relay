"use client";

import { tryChars } from "@relay/core/learn";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { useCallback, useEffect, useState } from "react";
import type { TryCard, TryOutcome } from "@/components/agents/queries";
import { commonQuestions, TestChatPanel, useTestChat } from "@/components/agents/test-chat";
import { ApiError, api, errorText } from "@/lib/api";

/*
 * /try#<secret>: chatting with a business's agent from a shared link, mostly on a phone. No account, and
 * nothing here knows more than a customer would. The secret is read in the browser and sent only in the
 * body of a request.
 */

type About = { agentName: string; businessName: string; handoffMessage: string; questions: string[] };

export function TryPage() {
  const [secret, setSecret] = useState<string | null>(null);
  const [about, setAbout] = useState<About | null>(null);
  const [problem, setProblem] = useState<{ gone: boolean; text: string } | null>(null);

  const open = useCallback(async () => {
    const value = window.location.hash.slice(1);
    setProblem(null);
    setAbout(null);
    setSecret(value);
    try {
      setAbout(await api<About>("/try-link/open", { method: "POST", json: { secret: value } }));
    } catch (err) {
      setProblem({ gone: err instanceof ApiError && err.status === 404, text: errorText(err) });
    }
  }, []);

  useEffect(() => {
    void open();
    // Pasting another link into the same tab only changes the part after "#".
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [open]);

  return (
    <div className="flex h-dvh flex-col bg-background">
      {problem ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<Icon name={problem.gone ? "link" : "alert"} />}
            title={problem.gone ? "This link has ended" : "Couldn't open this"}
            description={
              problem.gone ? "Links to try an agent work for a week. Ask for a new one." : problem.text
            }
            action={problem.gone ? null : <Button onClick={open}>Try again</Button>}
          />
        </div>
      ) : about && secret ? (
        <Chat key={secret} secret={secret} about={about} />
      ) : (
        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col gap-4 p-4" aria-busy>
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="flex-1" />
          <Skeleton className="h-10 w-full" />
        </div>
      )}
    </div>
  );
}

type Turn = {
  outcome: TryOutcome;
  cards: Pick<TryCard, "id" | "title" | "priceText" | "mediaCount" | "photo">[];
};

function Chat({ secret, about }: { secret: string; about: About }) {
  const chat = useTestChat(
    {
      name: about.agentName,
      handoffMessage: about.handoffMessage,
      ask: async (messages) => {
        const r = await api<Turn>("/try-link/turn", { method: "POST", json: { secret, messages } });
        return {
          outcome: r.outcome,
          wouldSend: null,
          tools: [],
          knowledge: [],
          usage: [],
          cards: r.cards.map((c) => ({
            ...c,
            description: "",
            details: [],
            primaryMediaId: null,
            variants: [],
          })),
        };
      },
    },
    { visitor: true },
  );
  return (
    <main className="mx-auto flex min-h-0 w-full max-w-lg flex-1 flex-col sm:py-6">
      <h1 className="px-4 pt-3 pb-2 text-center text-[13px] text-balance text-muted-foreground sm:pt-0">
        You're trying the AI agent of{" "}
        <span className="font-medium text-foreground">{about.businessName}</span>. Nothing is sent to anyone.
      </h1>
      <TestChatPanel
        agent={{ name: about.agentName }}
        chat={chat}
        suggestions={about.questions.length ? about.questions : commonQuestions}
        intro={`Ask ${about.agentName} anything a customer would.`}
        keepSuggesting
        maxLength={tryChars}
        className="h-auto min-h-0 flex-1 rounded-none border-x-0 border-b-0 sm:rounded-lg sm:border"
      />
    </main>
  );
}
