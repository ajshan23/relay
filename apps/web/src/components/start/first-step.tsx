"use client";

import { Icon, IconButton } from "@relay/ui/components/icon";
import { AgentAvatar } from "@relay/ui/components/person";
import { Panel } from "@relay/ui/components/section";
import { Button } from "@relay/ui/ui/button";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useBranch } from "@/components/shell/branch-context";
import { useMe } from "@/lib/me";
import { isWorking, type Start, useStart } from "./queries";

/**
 * At the top of Today while a business gets going: the one next thing to do.
 * Never shown to people who can't change her, and it can be closed; the next step shows again.
 */
export function FirstStep() {
  const { branch } = useBranch();
  const { can } = useMe();
  const { data } = useStart(can("agent.manage", branch.id));
  const [closed, close] = useClosed(branch.id);
  if (!data?.canManage) return null;
  if (closed === undefined) return null;
  const step = nextStep(data, closed);
  if (!step || closed.includes(step.id)) return null;
  const name = data.agent?.name ?? "Mira";
  return (
    <Panel
      padding="lg"
      className="relative flex flex-wrap items-center gap-4 border-primary/40 bg-accent pr-14"
    >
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
      <IconButton
        icon="close"
        label="Hide this"
        variant="ghost"
        className="absolute top-2 right-2"
        onClick={() => close(step.id)}
      />
    </Panel>
  );
}

type Step = { id: string; title: string; note: string; label: string; href: string };

/** How long the good news about her first customer stays up. */
const NEWS_MS = 3 * 86_400_000;

function nextStep(
  { agent, run, whatsapp, steps, oldChats, readyMade }: Start,
  closed: string[],
): Step | null {
  const name = agent?.name ?? "Mira";
  const live = agent?.status === "live";
  // Paused is a choice somebody made.
  if (agent?.status === "paused") return null;
  if (isWorking(run))
    return {
      id: "reading",
      title: `${name} is reading about your business`,
      note: "Come and see what she finds.",
      label: "Watch",
      href: "/start",
    };
  const learned = !!run?.facts || run?.errorCode === "ai_failed";
  if (!learned && !steps.tried && !live)
    return {
      id: "learn",
      title: "Meet Mira, your AI agent",
      note: "She reads your website or price list, and you can ask her anything a minute later.",
      label: "Let her learn my business",
      href: "/start",
    };
  if (!whatsapp)
    return {
      id: "connect",
      title: live ? `${name} is live, but WhatsApp isn't connected` : `${name} is ready for WhatsApp`,
      note: live
        ? "Connect your number and she starts answering."
        : "Connect your number. She answers no one until you say so.",
      label: "Connect WhatsApp",
      href: "/settings/channels",
    };
  // Worth doing, but nothing waits for it: closing it brings the next step.
  if (oldChats && !closed.includes("chats"))
    return {
      id: "chats",
      title: `${name} can learn from your old chats`,
      note: "She finds what customers ask most and what your team answers. You choose what she keeps.",
      label: "See how it works",
      href: "/agents?view=improve",
    };
  if (agent?.status === "testing")
    return {
      id: "testing",
      title: `${name} answers only you for now`,
      note: "Happy with her answers on WhatsApp? Choose which customers she takes.",
      label: "Let her answer customers",
      href: "/agents?view=go-live",
    };
  if (!live)
    return {
      id: "test",
      title: `Test ${name} on your real number`,
      note: "WhatsApp is connected. She answers only you until you let her answer customers.",
      label: "Test on WhatsApp",
      href: "/agents?view=go-live&test=1",
    };
  if (!steps.first_customer)
    // Only for a business that went live through this path: others have been live for long.
    return steps.live
      ? {
          id: "waiting",
          title: `${name} is live and waiting for her first customer`,
          note: "It shows here when she has answered one. You can step into any chat.",
          label: "Open the inbox",
          href: "/conversations",
        }
      : null;
  const news = Date.now() - new Date(steps.first_customer).getTime() < NEWS_MS;
  if (news && !closed.includes("first_customer") && !closed.includes("ready_made"))
    return {
      id: "first_customer",
      title: `${name} answered her first customer`,
      note: "See what they asked and what she said.",
      label: "See her chats",
      href: "/conversations?view=ai",
    };
  return readyMade
    ? {
        id: "ready_made",
        title: "Let Relay do a little more for you",
        note: "Greet people from your ads and ask customers how it went. Filled in with your details, off until you switch them on.",
        label: "Have a look",
        href: "/automations",
      }
    : null;
}

/** The steps someone closed in this browser, per branch (undefined until they have been looked up). */
function useClosed(branchId: string) {
  const key = `relay.first-step.${branchId}`;
  const [closed, setClosed] = useState<string[] | undefined>(undefined);
  useEffect(() => {
    try {
      setClosed((localStorage.getItem(key) ?? "").split(",").filter(Boolean));
    } catch {
      setClosed([]);
    }
  }, [key]);
  const close = (id: string) => {
    // The optional one stays closed; of the others only the latest counts, as before.
    const now = [...new Set([...(closed?.includes("chats") ? ["chats"] : []), id])];
    if (id === "chats") now.push(...(closed ?? []).filter((c) => c !== "chats"));
    setClosed(now);
    try {
      localStorage.setItem(key, now.join(","));
    } catch {
      // Blocked storage: it stays closed for this visit.
    }
  };
  return [closed, close] as const;
}
