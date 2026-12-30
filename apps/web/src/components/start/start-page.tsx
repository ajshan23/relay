"use client";

import { type BusinessFacts, hoursInShort } from "@relay/core/learn";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon, type IconName } from "@relay/ui/components/icon";
import { Mira, type MiraMood, MiraSays } from "@relay/ui/components/mira";
import { Panel } from "@relay/ui/components/section";
import { cn } from "@relay/ui/lib/utils";
import { Button } from "@relay/ui/ui/button";
import { Progress } from "@relay/ui/ui/progress";
import { Skeleton } from "@relay/ui/ui/skeleton";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";
import { RelayMark } from "@/components/account/auth-frame";
import { errorText } from "@/components/agents/agents-page";
import { useAskAgent, useKnowledge } from "@/components/agents/queries";
import { ShareLinkButton } from "@/components/agents/share-link";
import { commonQuestions, TestChatPanel, useTestChat } from "@/components/agents/test-chat";
import { useMe } from "@/lib/me";
import { addWebsite } from "./first-step";
import { Learned } from "./learned";
import { isWorking, type LearnRun, type Start, useStart, useStartActions } from "./queries";
import { TeachMissing } from "./teach-missing";
import { type Way, Ways } from "./ways";

/*
 * /start: a business's first day. Mira reads its website (or price list), shows what she learned, and
 * can be asked anything straight away, before WhatsApp is connected. Everything lives on the server:
 * leave halfway and come back to where it was. ?again=1 offers to read something else.
 */

export function StartPage() {
  const { me } = useMe();
  const q = useStart();
  const again = useSearchParams().get("again") === "1";
  const router = useRouter();
  // After a try that failed, people can go back to what she already knew.
  const [back, setBack] = useState(false);
  const run = (back ? q.data?.before : null) ?? q.data?.run ?? null;
  const working = isWorking(run);

  // Once she's reading, the address goes back to plain /start, so a reload shows the reading.
  useEffect(() => {
    if (!working) return;
    setBack(false);
    if (again) router.replace("/start");
  }, [again, working, router]);

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex items-center gap-3 border-b px-4 py-3 sm:px-6">
        <RelayMark className="size-6" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{me.organization?.name}</span>
        <Button asChild size="sm" variant="ghost">
          <Link href="/today">
            {run && !working ? "Go to Relay" : "Skip for now"}
            <Icon name="chevronRight" size="sm" />
          </Link>
        </Button>
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-10">
        {q.isError ? (
          <EmptyState
            mira="worried"
            title="Couldn't load this"
            description={errorText(q.error)}
            action={<Button onClick={() => q.refetch()}>Try again</Button>}
          />
        ) : !q.data ? (
          <div className="mx-auto flex w-full max-w-lg flex-col gap-4" aria-busy>
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-56 w-full" />
          </div>
        ) : !q.data.canManage && !run ? (
          <EmptyState
            mira="present"
            title="Ask a manager to set up Mira"
            description="Teaching the AI agent needs the “Teach and change the AI agent” permission."
          />
        ) : !working && (!run || again || (run.status === "failed" && run.errorCode !== "ai_failed")) ? (
          <Choose
            run={again ? null : run}
            url={run?.url ?? ""}
            onBack={
              q.data.before || run?.facts ? () => (again ? router.replace("/start") : setBack(true)) : null
            }
          />
        ) : run && !run.facts?.tried && working ? (
          <Reading run={run} />
        ) : run && q.data.agent ? (
          <Meet start={q.data} run={run} agent={q.data.agent} />
        ) : (
          <Choose run={null} url="" onBack={null} />
        )}
      </main>
    </div>
  );
}

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
      {children ? <p className="text-sm text-pretty text-muted-foreground">{children}</p> : null}
    </div>
  );
}

// ------------------------------------------------------------------ choosing what she reads

function Choose({
  run,
  url,
  onBack,
}: {
  run: LearnRun | null;
  url: string;
  /** Back to what she already knows, when she knows something. */
  onBack: (() => void) | null;
}) {
  // After a website that couldn't be read, the next best way is already open.
  const stuck = run?.errorCode === "blocked" || run?.errorCode === "no_text";
  const first: Way = stuck
    ? "tell"
    : run?.kind === "files"
      ? "files"
      : run?.kind === "text"
        ? "tell"
        : "website";
  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <Mira mood={run?.error ? "worried" : onBack ? "listening" : "wave"} once size="xl" />
        {onBack ? (
          <Heading title="What should Mira read next?">
            She adds it to what she already knows. It takes about a minute.
          </Heading>
        ) : (
          <Heading title="Meet Mira. Let her learn your business.">
            She answers your customers on WhatsApp. Show her what you do, then ask her anything a customer
            would. It takes about a minute.
          </Heading>
        )}
      </div>
      {run?.error ? (
        <Panel role="alert" className="flex items-start gap-3 border-warning bg-warning-soft text-[13px]">
          <Icon name="warning" size="sm" className="mt-0.5 text-warning" />
          <span>
            {run.error}
            {stuck ? " Tell her yourself or add your price list instead. It works just as well." : ""}
          </span>
        </Panel>
      ) : null}
      <Ways key={first} first={first} url={url} />
      {onBack ? (
        <Button variant="ghost" className="self-center" onClick={onBack}>
          <Icon name="arrowLeft" size="sm" />
          Back to Mira
        </Button>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ while she reads

/** Page titles without the part every page repeats ("Prices | Lumen Dental" → "Prices"). */
function shortTitles(items: LearnRun["items"]): string[] {
  const parts = items.map((i) => i.title.split(/\s+[|–—·•-]\s+/).filter(Boolean));
  const seen = new Map<string, number>();
  for (const p of parts) for (const part of new Set(p)) seen.set(part, (seen.get(part) ?? 0) + 1);
  return parts.map((p, n) => {
    const own = p.filter((part) => (seen.get(part) ?? 0) < Math.max(3, items.length / 3));
    return own[0] ?? items[n]?.title ?? "";
  });
}

const siteName = (url: string | null) => (url ? new URL(url).hostname.replace(/^www\./, "") : "");

function Reading({ run }: { run: LearnRun }) {
  const { stop } = useStartActions();
  const done = run.items.filter((i) => i.state === "read" || i.state === "skipped").length;
  const thinking = run.status === "thinking";
  const facts = run.facts;
  const titles = shortTitles(run.items);
  const what =
    run.kind === "website" ? siteName(run.url) : run.kind === "files" ? "your files" : "your notes";
  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <Mira mood={facts ? "talking" : "thinking"} size="xl" />
        <div role="status">
          <Heading
            title={
              facts
                ? "Mira is practising your customers' questions"
                : thinking
                  ? "Mira is working out what matters"
                  : `Mira is reading ${what}`
            }
          >
            {facts
              ? "Almost there."
              : thinking
                ? "Your prices, your hours, and what customers will ask."
                : "Then you can ask her anything."}
          </Heading>
        </div>
      </div>
      <Progress
        value={facts ? 90 : thinking ? 78 : run.items.length ? 5 + (done / run.items.length) * 70 : 5}
        aria-label="Progress"
      />
      {facts ? (
        <FirstFacts facts={facts} />
      ) : run.items.length ? (
        <Panel padding="none">
          <ul className="divide-y">
            {run.items.map((i, n) => (
              <li
                key={i.url ?? `${i.title}:${n}`}
                className={cn(
                  "flex items-center gap-3 px-4 py-2 text-sm transition-colors",
                  i.state === "waiting" && "text-muted-foreground",
                  i.state === "skipped" && "text-muted-foreground line-through decoration-border",
                )}
              >
                <Icon
                  name={i.state === "read" ? "success" : i.state === "reading" ? "loading" : "pending"}
                  size="sm"
                  className={cn(
                    i.state === "read" && "text-good",
                    i.state === "reading" && "animate-spin text-primary motion-reduce:animate-none",
                  )}
                />
                <span className="min-w-0 truncate">{titles[n]}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : (
        <Panel className="flex flex-col gap-3">
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-4 w-1/2" />
        </Panel>
      )}
      <Button variant="ghost" className="self-center" disabled={stop.isPending} onClick={() => stop.mutate()}>
        Stop and do it another way
      </Button>
    </div>
  );
}

/** The first things she found, one after the other, while she practises. */
function FirstFacts({ facts }: { facts: BusinessFacts }) {
  const found: [IconName, string | null][] = [
    ["business", facts.summary],
    ["clock", facts.hours.length ? hoursInShort(facts.hours) : facts.hoursText],
    ["location", facts.address],
    ["phone", facts.phone],
  ];
  return (
    <Panel padding="none">
      <ul className="divide-y">
        {found
          .filter(([, text]) => text)
          .map(([icon, text], n) => (
            <li
              key={icon}
              style={{ animationDelay: `${n * 350}ms` }}
              className="flex animate-drop-in items-start gap-3 px-4 py-3 text-sm [animation-fill-mode:both] motion-reduce:animate-none"
            >
              <Icon name={icon} size="sm" className="mt-0.5 text-primary" />
              <span className="min-w-0 flex-1 wrap-break-word">{text}</span>
            </li>
          ))}
      </ul>
    </Panel>
  );
}

// ------------------------------------------------------------------ meeting her

function Meet({ start, run, agent }: { start: Start; run: LearnRun; agent: NonNullable<Start["agent"]> }) {
  const { me } = useMe();
  const chat = useTestChat({ name: agent.name, ask: useAskAgent(agent.id) });
  const facts = run.facts;
  const taught = (useKnowledge().data ?? []).flatMap((s) => (s.kind === "qa" && s.qa ? [s.qa.question] : []));
  const questions = facts?.questions.length ? facts.questions : commonQuestions;
  const answered = chat.lines.some((l) => l.from === "agent");
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-80">
          <Heading
            title={
              answered ? `${agent.name} knows your business` : `${agent.name} is ready. Ask her something.`
            }
          >
            {run.errorCode === "ai_failed"
              ? run.error
              : "Pretend you're a customer. Her answers come only from what she read. Nothing is sent to anyone."}
          </Heading>
        </div>
        <Reaction chat={chat} />
      </div>
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <div className="lg:sticky lg:top-6 lg:order-2">
          <TestChatPanel
            agent={agent}
            chat={chat}
            showSources
            keepSuggesting
            suggestions={[...questions, ...taught.filter((q) => facts?.missing.includes(q))]}
            intro={
              facts?.questions.length
                ? "Tap a question your customers would ask, or write your own."
                : "Write as a customer would."
            }
            className="h-[min(620px,75dvh)] shadow-sm"
          />
          {start.canManage ? (
            <ShareLinkButton
              agent={agent}
              businessName={me.organization?.name ?? "our business"}
              className="mt-3 w-full"
            />
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col gap-8 lg:order-1">
          {start.canManage && facts ? (
            <TeachMissing
              questions={facts.missing}
              busy={chat.pending}
              onAsk={(question) => chat.send(question, { fresh: true })}
            />
          ) : null}
          {facts ? <Learned start={start} facts={facts} /> : null}
          <NextStep start={start} agent={agent} />
          {start.canManage ? (
            <Button asChild variant="ghost" size="sm" className="self-start text-muted-foreground">
              <Link href="/start?again=1">
                <Icon name="refresh" size="sm" />
                Let her read something else
              </Link>
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Mira following her own test chat: ready, thinking about a question, and pleased with an answer. */
function Reaction({ chat }: { chat: ReturnType<typeof useTestChat> }) {
  const answers = chat.lines.filter((l) => l.from === "agent").length;
  const passedOn = chat.ended;
  const [mood, text]: [MiraMood, string] = chat.pending
    ? ["thinking", "Hmm, let me look that up…"]
    : passedOn
      ? ["present", "That one is for your team. I'd pass the chat to a person."]
      : answers === 0
        ? ["excited", "I've done my reading! Go on, ask me something."]
        : answers === 1
          ? ["happy", "How was that? If something's off, correct me and I'll remember."]
          : ["proud", "I'm getting the hang of this. Try me with a hard one!"];
  return (
    <MiraSays mood={mood} once={mood !== "thinking"} className="sm:max-w-[380px]">
      {text}
    </MiraSays>
  );
}

/** The one thing to do next. */
function NextStep({ start, agent }: { start: Start; agent: NonNullable<Start["agent"]> }) {
  const live = agent.status === "live";
  const reachable = start.whatsapp || start.website;
  const next = !reachable
    ? {
        title: `Put ${agent.name} in front of your customers`,
        note: "Connect your WhatsApp number or add a chat to your website. She answers no one until you say so.",
        label: "Connect WhatsApp",
        href: "/settings/channels",
        other: addWebsite,
      }
    : !start.whatsapp && !live
      ? {
          title: `Let ${agent.name} answer on your website`,
          note: "The chat for your website is there. Visitors get no answers from her until you say so.",
          label: "Let her answer",
          href: "/agents?view=go-live",
        }
      : agent.status === "testing"
        ? {
            title: `${agent.name} answers only you for now`,
            note: "Happy with her answers on WhatsApp? Choose which customers she takes.",
            label: "Let her answer customers",
            href: "/agents?view=go-live",
          }
        : !live
          ? {
              title: `Test ${agent.name} on your real number`,
              note: "WhatsApp is connected. She answers only you until you let her answer customers.",
              label: "Test on WhatsApp",
              href: "/agents?view=go-live&test=1",
            }
          : {
              title: `${agent.name} is live`,
              note: "See who she's helping, and who is waiting for you.",
              label: "Open Today",
              href: "/today",
            };
  return (
    <Panel padding="lg" className="flex flex-wrap items-center gap-4 border-primary/40 bg-accent">
      <Mira
        mood={live && reachable ? "dance" : "present"}
        once={!(live && reachable)}
        size="md"
        className="-my-2"
      />
      <div className="min-w-0 flex-1 basis-52">
        <p className="font-medium">{next.title}</p>
        <p className="text-[13px] text-muted-foreground">{next.note}</p>
      </div>
      {"other" in next && next.other ? (
        <Button asChild variant="outline">
          <Link href={next.other.href}>{next.other.label}</Link>
        </Button>
      ) : null}
      <Button asChild>
        <Link href={next.href}>
          {next.label}
          <Icon name="arrowRight" size="sm" />
        </Link>
      </Button>
    </Panel>
  );
}
