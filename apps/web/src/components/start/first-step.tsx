"use client";

import { Icon, IconButton } from "@relay/ui/components/icon";
import { Mira, type MiraMood } from "@relay/ui/components/mira";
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
  return (
    <Panel
      padding="lg"
      className="relative flex flex-wrap items-center gap-4 border-primary/40 bg-accent pr-14"
    >
      <Mira mood={moods[step.id] ?? "present"} once={step.id !== "reading"} size="md" className="-my-2" />
      <div className="min-w-0 flex-1 basis-56">
        <p className="font-medium">{step.title}</p>
        <p className="text-[13px] text-muted-foreground">{step.note}</p>
      </div>
      {step.other ? (
        <Button asChild variant="outline">
          <Link href={step.other.href}>{step.other.label}</Link>
        </Button>
      ) : null}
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

/** What Mira does beside each step. */
const moods: Record<string, MiraMood> = {
  reading: "thinking",
  learn: "wave",
  connect: "present",
  website: "present",
  chats: "listening",
  testing: "wink",
  test: "excited",
  waiting: "listening",
  first_customer: "dance",
  ready_made: "present",
};

type Step = {
  id: string;
  title: string;
  note: string;
  label: string;
  href: string;
  /** Another way to the same goal. */
  other?: { label: string; href: string };
};

/** Where a chat for the website is added, for those who can't connect a number (yet). */
export const addWebsite = { label: "Add her to your website", href: "/settings/channels?add=website" };

/** How long the good news about her first customer stays up. */
const NEWS_MS = 3 * 86_400_000;

function nextStep(
  { agent, run, whatsapp, website, steps, oldChats, readyMade }: Start,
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
  if (!whatsapp && !website)
    return {
      id: "connect",
      title: live ? `${name} is live, but nobody can reach her yet` : `${name} is ready for your customers`,
      note: live
        ? "Connect your WhatsApp number or add a chat to your website, and she starts answering."
        : "Connect your WhatsApp number or add a chat to your website. She answers no one until you say so.",
      label: "Connect WhatsApp",
      href: "/settings/channels",
      other: addWebsite,
    };
  if (!whatsapp && !live)
    return {
      id: "website",
      title: `Let ${name} answer on your website`,
      note: "The chat for your website is there. Visitors get no answers from her until you say so.",
      label: "Let her answer",
      href: "/agents?view=go-live",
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
