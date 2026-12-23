"use client";

import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { RadioGroup, RadioGroupItem } from "@relay/ui/ui/radio-group";
import { useState } from "react";
import { errorText } from "./agents-page";
import { type Agent, type AgentsOverview, useAgentActions } from "./queries";

/*
 * Going live always asks who the agent should answer. Without that, "live" could mean answering no one:
 * new chats are only hers when she's told to take them, or when an automation hands them over.
 */

type Who = "everyone" | "automations";

/** `ask()` opens the question; `pause()` stops her. Render `dialog` once on the page. */
export function useGoLive(agent: Agent, overview: Pick<AgentsOverview, "agents">) {
  const { setStatus } = useAgentActions();
  const [open, setOpen] = useState(false);
  const [who, setWho] = useState<Who>("everyone");
  // Only one live agent per branch answers new chats.
  const taken = overview.agents.find((a) => a.id !== agent.id && a.answerUnclaimed && a.status === "live");

  const ask = () => {
    setWho(taken ? "automations" : "everyone");
    setOpen(true);
  };
  const goLive = () =>
    setStatus.mutate(
      { id: agent.id, status: "live", answerUnclaimed: who === "everyone" },
      {
        onSuccess: () => {
          setOpen(false);
          notify.success(`${agent.name} is live`, {
            description:
              who === "everyone"
                ? "New chats get an answer from now on."
                : "Chats your automations hand over get an answer from now on.",
          });
        },
        onError: (err) => notify.error("Not live", { description: errorText(err) }),
      },
    );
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

  const options: { value: Who; title: string; note: string; disabled?: boolean }[] = [
    {
      value: "everyone",
      title: "Every new chat",
      note: taken
        ? `${taken.name} already does this in this branch. Pause ${taken.name} first.`
        : `When a customer writes and nobody on your team has the chat, ${agent.name} answers. She hands over when a person is needed.`,
      disabled: !!taken,
    },
    {
      value: "automations",
      title: "Only chats my automations hand over",
      note: "Everything else stays with your team. This needs an automation with a “Hand to AI agent” step.",
    },
  ];

  const dialog = (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title={`Who should ${agent.name} answer?`}
      description="You can change this or pause at any time."
      size="sm"
      footer={
        <ModalActions>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Not yet
          </Button>
          <Button onClick={goLive} disabled={setStatus.isPending}>
            <Icon name="play" />
            {setStatus.isPending ? "Going live…" : "Go live"}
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
            <RadioGroupItem id={`live-${o.value}`} value={o.value} disabled={o.disabled} className="mt-0.5" />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{o.title}</span>
              <span className="text-[13px] text-muted-foreground">{o.note}</span>
            </span>
          </label>
        ))}
      </RadioGroup>
    </Modal>
  );
  return { ask, pause, dialog, busy: setStatus.isPending };
}
