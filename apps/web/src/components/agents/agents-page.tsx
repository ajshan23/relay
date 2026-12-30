"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Mira } from "@relay/ui/components/mira";
import { AgentAvatar } from "@relay/ui/components/person";
import { Panel } from "@relay/ui/components/section";
import { Tag } from "@relay/ui/components/tag";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BookingsView } from "@/components/bookings/bookings-view";
import { BookingSettingsView } from "@/components/bookings/settings-view";
import { Gallery } from "@/components/catalog/gallery";
import { ImportView } from "@/components/catalog/import-view";
import { ItemsView } from "@/components/catalog/items-view";
import { TypesView } from "@/components/catalog/types-view";
import { errorText } from "@/lib/api";
import { AgentSwitcher, useSelectedAgent } from "./agent-switcher";
import { GoLiveView } from "./go-live";
import { useGoLive } from "./go-live-dialog";
import { ImproveView } from "./improve";
import { KnowledgeView } from "./knowledge";
import { type Agent, type AgentsOverview, useAgentActions, useAgents } from "./queries";
import { TeachView } from "./teach";
import { ToolsView } from "./tools";
import { TryView } from "./try";

/*
 * /agents: the branch's AI agent. The sub-menu picks the view (?view=): Teach, Try, Go live, Improve,
 * and the three kinds of knowledge. With no agent yet, the page offers to set one up.
 */

const titles: Record<string, { title: string; description: string }> = {
  teach: {
    title: "Teach",
    description: "Who your agent is, what its job is, and when it hands a chat to your team.",
  },
  tools: {
    title: "Tools",
    description: "Let your agent look things up and do things in your own system: orders, bookings, stock.",
  },
  try: {
    title: "Try",
    description: "Chat with your agent here before customers do. Nothing is sent on WhatsApp.",
  },
  "go-live": { title: "Go live", description: "Decide which chats your agent answers, and when." },
  improve: {
    title: "Improve",
    description: "Teach your agent from real chats: what your team usually answers, and what it couldn't.",
  },
  website: { title: "Website", description: "Pages from your website your agent can read and answer from." },
  files: { title: "Files", description: "Price lists, brochures and policies your agent can answer from." },
  "questions-and-answers": {
    title: "Questions and answers",
    description: "Exact answers to the questions customers ask most, and short notes.",
  },
  bookings: {
    title: "Bookings",
    description: "Bookings Mira makes on WhatsApp and ones your team adds, for the next two weeks.",
  },
  "booking-settings": {
    title: "Booking settings",
    description: "Opening hours, how bookings work, and the reminders customers get.",
  },
  items: {
    title: "Catalogue",
    description: "What this branch sells, with prices, photos and videos. Mira shows them to customers.",
  },
  "types-and-fields": {
    title: "Types and fields",
    description: "The kinds of things you sell and the details each one has. Shared by every branch.",
  },
  import: {
    title: "Import",
    description: "Add or update many items at once from an Excel or CSV file.",
  },
};

/** Catalogue views work without an AI agent: the team uses the catalogue too. */
const catalogViews = new Set(["items", "types-and-fields", "import", "bookings", "booking-settings"]);

export const statusWords: Record<
  Agent["status"],
  { label: string; tone: "good" | "plain" | "warning" | "primary" }
> = {
  live: { label: "Live", tone: "good" },
  draft: { label: "Not live yet", tone: "plain" },
  paused: { label: "Paused", tone: "warning" },
  testing: { label: "Testing", tone: "primary" },
};

export { errorText };

export function AgentsPage() {
  const params = useSearchParams();
  const view = titles[params.get("view") ?? ""] ? (params.get("view") as string) : "teach";
  const q = useAgents();
  const { agent, select } = useSelectedAgent(q.data?.agents);
  const head = titles[view] ?? { title: "Teach", description: "" };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 pt-6 pb-16 sm:px-8">
      {catalogViews.has(view) ? (
        <>
          <header className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{head.title}</h1>
            <p className="text-sm text-muted-foreground">{head.description}</p>
          </header>
          {view === "items" ? (
            <ItemsView gallery={(item) => <Gallery item={item} />} />
          ) : view === "bookings" ? (
            <BookingsView />
          ) : view === "booking-settings" ? (
            <BookingSettingsView />
          ) : view === "import" ? (
            <ImportView />
          ) : (
            <TypesView />
          )}
        </>
      ) : q.isPending ? (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-48 w-full" />
        </div>
      ) : q.isError ? (
        <EmptyState
          mira="worried"
          title="Couldn't load your AI agent"
          description={errorText(q.error)}
          action={<Button onClick={() => q.refetch()}>Try again</Button>}
        />
      ) : !agent ? (
        <SetUpAgent canManage={!!q.data?.canManage} starters={q.data?.starters ?? []} />
      ) : (
        <>
          <header className="flex flex-wrap items-start gap-4">
            <AgentAvatar name={agent.name} size="lg" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <AgentSwitcher
                  agents={q.data.agents}
                  agent={agent}
                  onSelect={select}
                  canManage={q.data.canManage}
                  starters={q.data.starters}
                />
                <Tag size="sm" tone={statusWords[agent.status].tone}>
                  {statusWords[agent.status].label}
                </Tag>
              </div>
              <p className="text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{head.title}:</span> {head.description}
              </p>
            </div>
            {q.data.canManage ? <LiveButton agent={agent} overview={q.data} /> : null}
          </header>
          {!q.data.aiReady ? (
            <Panel className="flex items-start gap-3 border-warning bg-warning-soft text-[13px]">
              <Icon name="warning" size="sm" className="mt-0.5 text-warning" />
              <span>
                The AI isn't switched on for this server yet, so {agent.name} can't answer. You can still
                teach it and add knowledge.
              </span>
            </Panel>
          ) : null}
          {/* Keyed by agent: switching agents starts each view fresh (no half-typed form or Try chat). */}
          {view === "teach" ? (
            <TeachView
              key={agent.id}
              agent={agent}
              canManage={q.data.canManage}
              voiceReady={q.data.voiceReady}
            />
          ) : null}
          {view === "tools" ? <ToolsView key={agent.id} agent={agent} /> : null}
          {view === "try" ? (
            <TryView key={agent.id} agent={agent} aiReady={q.data.aiReady} canManage={q.data.canManage} />
          ) : null}
          {view === "go-live" ? <GoLiveView key={agent.id} agent={agent} overview={q.data} /> : null}
          {view === "improve" ? (
            <ImproveView key={agent.id} agent={agent} canManage={q.data.canManage} aiReady={q.data.aiReady} />
          ) : null}
          {view === "website" ? <KnowledgeView kind="website" canManage={q.data.canManage} /> : null}
          {view === "files" ? <KnowledgeView kind="file" canManage={q.data.canManage} /> : null}
          {view === "questions-and-answers" ? <KnowledgeView kind="qa" canManage={q.data.canManage} /> : null}
        </>
      )}
    </div>
  );
}

/** Pause or go live from any view, not only on the Go live page. */
function LiveButton({ agent, overview }: { agent: Agent; overview: AgentsOverview }) {
  const { ask, pause, dialog, busy } = useGoLive(agent, overview);
  const live = agent.status === "live";
  return (
    <>
      <Button
        variant={live ? "outline" : "default"}
        size="sm"
        disabled={busy}
        onClick={() => (live ? pause() : ask())}
      >
        <Icon name={live ? "pause" : "play"} />
        {live ? "Pause" : "Go live"}
      </Button>
      {dialog}
    </>
  );
}

function SetUpAgent({
  canManage,
  starters,
}: {
  canManage: boolean;
  starters: { id: string; label: string; instructions: string }[];
}) {
  const { create } = useAgentActions();
  const start = (starter?: string) =>
    create.mutate(
      { starter },
      {
        onSuccess: () => notify.success("Mira is ready to learn"),
        onError: (err) => notify.error("Couldn't set up the agent", { description: errorText(err) }),
      },
    );
  return (
    <div className="flex flex-col items-center gap-8 py-10 text-center">
      <Mira mood="wave" once size="xl" />
      <div className="flex max-w-lg flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">Meet Mira, your AI agent</h1>
        <p className="text-sm text-muted-foreground">
          Mira answers your customers on WhatsApp from what you teach her, and hands the chat to your team
          when a person is needed.
        </p>
      </div>
      {canManage ? (
        <div className="flex flex-col items-center gap-2">
          <Button asChild size="lg">
            <Link href="/start">
              <Icon name="sparkles" />
              Let Mira learn my business
            </Link>
          </Button>
          <p className="text-[13px] text-muted-foreground">
            She reads your website or price list and is ready to try in about a minute.
          </p>
        </div>
      ) : null}
      {canManage ? <p className="text-sm font-medium">Or start with a job and teach her yourself</p> : null}
      {canManage ? (
        <div className="grid w-full max-w-3xl gap-3 sm:grid-cols-3">
          {starters.map((s) => (
            <button
              key={s.id}
              type="button"
              disabled={create.isPending}
              onClick={() => start(s.id)}
              className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-left transition-colors hover:border-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
            >
              <span className="font-medium">{s.label}</span>
              <span className="line-clamp-4 text-[13px] text-muted-foreground">
                {s.instructions.split("\n")[0]}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Ask a manager of this branch to set up the AI agent.</p>
      )}
      {canManage ? (
        <Button variant="ghost" disabled={create.isPending} onClick={() => start()}>
          Start from a blank page
        </Button>
      ) : null}
    </div>
  );
}
