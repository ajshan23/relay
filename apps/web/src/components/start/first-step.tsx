"use client";

import { Icon } from "@relay/ui/components/icon";
import { AgentAvatar } from "@relay/ui/components/person";
import { Panel } from "@relay/ui/components/section";
import { Button } from "@relay/ui/ui/button";
import Link from "next/link";
import { useBranch } from "@/components/shell/branch-context";
import { useMe } from "@/lib/me";
import { isWorking, useStart } from "./queries";

/**
 * At the top of Today while the agent isn't answering customers yet: the one next thing to do. Gone
 * once she's live on WhatsApp, and never shown to people who can't change her.
 */
export function FirstStep() {
  const { branch } = useBranch();
  const { can } = useMe();
  const { data } = useStart(can("agent.manage", branch.id));
  if (!data?.canManage) return null;
  const { agent, run, whatsapp } = data;
  // Paused is a choice somebody made; live on WhatsApp is the goal reached.
  const live = agent?.status === "live";
  if (agent?.status === "paused" || (live && whatsapp)) return null;
  const name = agent?.name ?? "Mira";
  const learned = !!run?.facts || run?.errorCode === "ai_failed";
  const step = isWorking(run)
    ? {
        title: `${name} is reading about your business`,
        note: "Come and see what she finds.",
        label: "Watch",
        href: "/start",
      }
    : !learned && !data.steps.tried && !live
      ? {
          title: "Meet Mira, your AI agent",
          note: "She reads your website or price list, and you can ask her anything a minute later.",
          label: "Let her learn my business",
          href: "/start",
        }
      : !whatsapp
        ? {
            title: live ? `${name} is live, but WhatsApp isn't connected` : `${name} is ready for WhatsApp`,
            note: live
              ? "Connect your number and she starts answering."
              : "Connect your number. She answers no one until you say so.",
            label: "Connect WhatsApp",
            href: "/settings/channels",
          }
        : {
            title: `${name} isn't answering customers yet`,
            note: "WhatsApp is connected. Choose which chats she takes, then go live.",
            label: "Go live",
            href: "/agents?view=go-live",
          };
  return (
    <Panel padding="lg" className="flex flex-wrap items-center gap-4 border-primary/40 bg-accent">
      <AgentAvatar name={name} size="lg" decorative />
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-medium">{step.title}</p>
        <p className="text-[13px] text-muted-foreground">{step.note}</p>
      </div>
      <Button asChild>
        <Link href={step.href}>
          {step.label}
          <Icon name="arrowRight" size="sm" />
        </Link>
      </Button>
      {learned && step.href !== "/start" ? (
        <Button asChild variant="ghost">
          <Link href="/start">Try her again</Link>
        </Button>
      ) : null}
    </Panel>
  );
}
