"use client";

import { hoursInShort } from "@relay/core/learn";
import { Icon } from "@relay/ui/components/icon";
import { Mira } from "@relay/ui/components/mira";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { Tag } from "@relay/ui/components/tag";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { RadioGroup, RadioGroupItem } from "@relay/ui/ui/radio-group";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { errorText } from "./agents-page";
import { type Agent, type AgentsOverview, useAgentActions } from "./queries";
import { TestOnWhatsApp } from "./test-on-whatsapp";

/*
 * Going live always asks who the agent should answer. Without that, "live" could mean answering no one:
 * new chats are only hers when she's told to take them, or when an automation hands them over. Someone
 * who hasn't tried her on the real number yet is offered that first.
 */

type Who = "testers" | "everyone" | "closed" | "automations";

/**
 * `ask()` opens the question, `test()` the test on WhatsApp, `pause()` stops her. Render `dialog` once.
 * `testFirst` opens the test straight away (a link that says "Test on WhatsApp").
 */
export function useGoLive(
  agent: Agent,
  overview: Pick<AgentsOverview, "agents" | "opening">,
  { testFirst = false } = {},
) {
  const { setStatus } = useAgentActions();
  const [open, setOpen] = useState<"ask" | "test" | "live" | null>(
    testFirst && agent.status !== "live" ? "test" : null,
  );
  const [who, setWho] = useState<Who>("everyone");
  // Only one live agent per branch answers new chats.
  const taken = overview.agents.find((a) => a.id !== agent.id && a.answerUnclaimed && a.status === "live");
  const testing = agent.status === "testing";

  const ask = () => {
    setWho(
      agent.status === "draft" ? "testers" : taken ? "automations" : agent.afterHours ? "closed" : "everyone",
    );
    setOpen("ask");
  };
  const words: Record<Exclude<Who, "testers">, string> = {
    everyone: "New chats get an answer from now on.",
    closed: "New chats get an answer whenever you're closed.",
    automations: "Chats your automations hand over get an answer from now on.",
  };
  const goLive = () => {
    if (who === "testers") return setOpen("test");
    setStatus.mutate(
      {
        id: agent.id,
        status: "live",
        answerUnclaimed: who !== "automations",
        afterHours: who === "closed",
      },
      {
        onSuccess: () => {
          // Putting her live is the moment all the setting up was for. Changing who she answers isn't.
          if (agent.status === "live") {
            setOpen(null);
            notify.success(`${agent.name} is live`, { description: words[who] });
          } else setOpen("live");
        },
        onError: (err) => notify.error("Not live", { description: errorText(err) }),
      },
    );
  };
  const pause = () =>
    setStatus.mutate(
      { id: agent.id, status: "paused" },
      {
        onSuccess: () =>
          notify.success(`${agent.name} is paused`, {
            description:
              "It stops answering new messages. Chats it's in now go back to your team on their next message.",
          }),
        onError: (err) => notify.error("Not paused", { description: errorText(err) }),
      },
    );

  const takenNote = `${taken?.name} already does this in this branch. Pause ${taken?.name} first.`;
  const options: { value: Who; title: string; note: ReactNode; disabled?: boolean; first?: boolean }[] = [
    ...(testing
      ? []
      : [
          {
            value: "testers" as const,
            title: "Only me, to test first",
            note: "Try her on your real WhatsApp number. Customers get no answers from her yet.",
            first: true,
          },
        ]),
    {
      value: "everyone",
      title: "Every new chat",
      note: taken
        ? takenNote
        : `When a customer writes and nobody on your team has the chat, ${agent.name} answers. She hands over when a person is needed.`,
      disabled: !!taken,
    },
    {
      value: "closed",
      title: "Only when we're closed",
      note: taken ? (
        takenNote
      ) : (
        <>
          Your team answers while you're open. Your hours:{" "}
          {hoursInShort(overview.opening.hours) || "none set"}.
        </>
      ),
      disabled: !!taken,
    },
    {
      value: "automations",
      title: "Only chats my automations hand over",
      note: "Everything else stays with your team. This needs an automation with a “Hand to AI agent” step.",
    },
  ];

  const dialog = (
    <>
      <Modal
        open={open === "ask"}
        onOpenChange={(o) => !o && setOpen(null)}
        title={`Who should ${agent.name} answer?`}
        description="You can change this or pause at any time."
        size="sm"
        mira="listening"
        footer={
          <ModalActions>
            <Button variant="outline" onClick={() => setOpen(null)}>
              Not yet
            </Button>
            <Button onClick={goLive} disabled={setStatus.isPending}>
              <Icon name={who === "testers" ? "whatsapp" : "play"} />
              {setStatus.isPending ? "Going live…" : who === "testers" ? "Start testing" : "Go live"}
            </Button>
          </ModalActions>
        }
      >
        <RadioGroup
          value={who}
          onValueChange={(v) => setWho(v as Who)}
          aria-label={`Who should ${agent.name} answer?`}
          className="gap-2 px-6 pb-5"
        >
          {options.map((o) => (
            <label
              key={o.value}
              htmlFor={`live-${o.value}`}
              className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-accent has-disabled:cursor-not-allowed has-disabled:opacity-60"
            >
              <RadioGroupItem
                id={`live-${o.value}`}
                value={o.value}
                disabled={o.disabled}
                className="mt-0.5"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {o.title}
                  {o.first ? (
                    <Tag size="sm" tone="primary">
                      Recommended
                    </Tag>
                  ) : null}
                </span>
                <span className="text-[13px] text-muted-foreground">{o.note}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </Modal>
      <Modal
        open={open === "live"}
        onOpenChange={(o) => !o && setOpen(null)}
        title={<span className="sr-only">{agent.name} is live</span>}
        size="sm"
      >
        <div className="flex flex-col items-center gap-4 pb-2 text-center">
          <Mira mood="dance" size="xl" />
          <div className="flex flex-col gap-1">
            <p className="text-xl font-semibold tracking-tight">{agent.name} is live!</p>
            <p className="text-sm text-pretty text-muted-foreground">
              {who === "testers" ? null : words[who]} You can step into any chat, and she steps back.
            </p>
          </div>
          <div className="flex w-full flex-col gap-2 pt-1">
            <Button asChild size="lg">
              <Link href="/conversations">Watch the inbox</Link>
            </Button>
            <Button variant="ghost" onClick={() => setOpen(null)}>
              Stay here
            </Button>
          </div>
        </div>
      </Modal>
      {open === "test" ? (
        <TestOnWhatsApp
          agent={agent}
          onClose={() => setOpen(null)}
          onGoLive={() => {
            setWho(taken ? "automations" : "everyone");
            setOpen("ask");
          }}
        />
      ) : null}
    </>
  );
  return { ask, test: () => setOpen("test"), pause, dialog, busy: setStatus.isPending };
}
