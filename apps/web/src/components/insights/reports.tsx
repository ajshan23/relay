"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Person } from "@relay/ui/components/person";
import { Panel, Section } from "@relay/ui/components/section";
import { SelectField } from "@relay/ui/components/select-field";
import { Stat, StatGroup } from "@relay/ui/components/stat";
import { Tag } from "@relay/ui/components/tag";
import type { ChartConfig } from "@relay/ui/ui/chart";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@relay/ui/ui/table";
import Link from "next/link";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { BarsByDay, BusiestHours, DurationLinesByDay, RankedBars, StackedAreaByDay } from "./charts";
import { change, count, duration, percent, periodLabel } from "./format";
import { presetRange, usePeriod } from "./period";
import {
  type Range,
  type Totals,
  useAiAgentReport,
  useBranchesReport,
  useCampaignsReport,
  useConversationsReport,
  useOverview,
} from "./queries";

/*
 * The Insights reports. Each shows its period's numbers against the period just before, then charts
 * and tables. One branch at a time (Branches compares them side by side).
 */

function Loading() {
  return (
    <div className="flex flex-col gap-6" aria-busy>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
          <Skeleton key={i} className="h-28" />
        ))}
      </div>
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

function Failed({ retry }: { retry: () => void }) {
  return (
    <EmptyState
      icon={<Icon name="alert" />}
      title="Couldn't load this report"
      description="Check your connection and try again."
      action={
        <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={retry}>
          Try again
        </button>
      }
    />
  );
}

/** A Stat with its change against the period before. */
function Compared({
  label,
  value,
  now,
  before,
  better = "up",
}: {
  label: string;
  value: string;
  now: number | null;
  before: number | null;
  better?: "up" | "down";
}) {
  const c = change(now, before, { better });
  return <Stat label={label} value={value} note={c?.note} trend={c?.trend} />;
}

const share = (t: Totals) => (t.conversations ? t.aiOnly / t.conversations : 0);

function NoData({ what }: { what: string }) {
  return (
    <EmptyState
      size="sm"
      icon={<Icon name="insights" />}
      title={`No ${what} in this period`}
      description="Pick a longer period, or come back once customers have written in."
    />
  );
}

// ------------------------------------------------------------------ Overview

const whoAnswered = {
  ai: { label: "AI agent", color: "var(--chart-1)" },
  team: { label: "Team", color: "var(--chart-2)" },
} satisfies ChartConfig;

export function OverviewReport() {
  const { range } = usePeriod();
  const q = useOverview(range);
  if (q.isError) return <Failed retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const { totals: t, previous: p } = q.data;
  return (
    <div className="flex flex-col gap-8">
      <StatGroup className="grid-cols-2">
        <Compared
          label="Conversations"
          value={count(t.conversations)}
          now={t.conversations}
          before={p.conversations}
        />
        <Compared
          label="New contacts"
          value={count(t.newContacts)}
          now={t.newContacts}
          before={p.newContacts}
        />
        <Compared
          label="Answered by the AI agent alone"
          value={percent(t.aiOnly, t.conversations)}
          now={share(t)}
          before={share(p)}
        />
        <Compared
          label="Typical first reply"
          value={duration(t.replyMedianSec)}
          now={t.replyMedianSec}
          before={p.replyMedianSec}
          better="down"
        />
        <Compared
          label="Messages from customers"
          value={count(t.messagesIn)}
          now={t.messagesIn}
          before={p.messagesIn}
        />
        <Compared
          label="Messages you sent"
          value={count(t.messagesOut)}
          now={t.messagesOut}
          before={p.messagesOut}
        />
        <Compared label="Bookings made" value={count(t.bookings)} now={t.bookings} before={p.bookings} />
        <Compared
          label="Hand-overs to the team"
          value={count(t.handoffs)}
          now={t.handoffs}
          before={p.handoffs}
          better="down"
        />
      </StatGroup>

      <Section
        title="Conversations by day"
        description="Chats with customer messages each day, and who replied: the AI agent, your team, or both."
      >
        <Panel padding="lg">
          {t.conversations ? (
            <StackedAreaByDay data={q.data.daily} config={whoAnswered} keys={["ai", "team"]} />
          ) : (
            <NoData what="conversations" />
          )}
        </Panel>
      </Section>

      <Section title="Busiest hours" description="When customers write to you. Plan your team around it.">
        <Panel padding="lg">
          <BusiestHours data={q.data.hours} />
        </Panel>
      </Section>
    </div>
  );
}

// ------------------------------------------------------------------ Conversations

const openedClosed = {
  opened: { label: "New chats", color: "var(--chart-4)" },
  closed: { label: "Closed", color: "var(--chart-2)" },
} satisfies ChartConfig;
const replyLines = {
  medianSec: { label: "Typical reply", color: "var(--chart-1)" },
  p90Sec: { label: "Slowest 10%", color: "var(--chart-3)" },
} satisfies ChartConfig;

export function ConversationsReport() {
  const { range } = usePeriod();
  const q = useConversationsReport(range);
  if (q.isError) return <Failed retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const { totals: t, previous: p, backlog } = q.data;
  return (
    <div className="flex flex-col gap-8">
      <StatGroup className="grid-cols-2">
        <Compared
          label="Conversations"
          value={count(t.conversations)}
          now={t.conversations}
          before={p.conversations}
        />
        <Compared label="Closed" value={count(t.closed)} now={t.closed} before={p.closed} />
        <Compared
          label="Typical reply time"
          value={duration(t.replyMedianSec)}
          now={t.replyMedianSec}
          before={p.replyMedianSec}
          better="down"
        />
        <Compared
          label="Slowest 10% waited"
          value={duration(t.replyP90Sec)}
          now={t.replyP90Sec}
          before={p.replyP90Sec}
          better="down"
        />
      </StatGroup>

      <Section title="Right now" description="Open chats in this branch at this moment.">
        <StatGroup variant="strip">
          <Stat label="Open" value={count(backlog.open)} />
          <Stat label="Waiting for a person" value={count(backlog.needsYou)} />
          <Stat label="Unassigned" value={count(backlog.unassigned)} />
          <Stat label="With the AI agent" value={count(backlog.withAi)} />
        </StatGroup>
      </Section>

      <div className="grid gap-8 xl:grid-cols-2">
        <Section title="New and closed chats" description="New conversations against chats closed, each day.">
          <Panel padding="lg">
            <BarsByDay data={q.data.daily} config={openedClosed} keys={["opened", "closed"]} />
          </Panel>
        </Section>
        <Section
          title="Reply time"
          description="From a customer's message to the first reply (AI agent, teammate or automation)."
        >
          <Panel padding="lg">
            {q.data.replyTimes.some((r) => r.medianSec !== null) ? (
              <DurationLinesByDay
                data={q.data.replyTimes}
                config={replyLines}
                keys={["medianSec", "p90Sec"]}
              />
            ) : (
              <NoData what="replies" />
            )}
          </Panel>
        </Section>
      </div>

      <Section
        title="Your team"
        description="Replies each teammate sent, and how fast they answered customers."
      >
        <Panel padding="none">
          {q.data.teammates.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Teammate</TableHead>
                  <TableHead className="text-right">Chats</TableHead>
                  <TableHead className="text-right">Replies</TableHead>
                  <TableHead className="pr-4 text-right">Typical reply time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {q.data.teammates.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="pl-4">
                      <span className="flex items-center gap-2">
                        <Person name={m.name} src={m.image ?? undefined} size="sm" decorative />
                        <span className="font-medium">{m.name}</span>
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{count(m.chats)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(m.replies)}</TableCell>
                    <TableCell className="pr-4 text-right tabular-nums">
                      {duration(m.replyMedianSec)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <NoData what="replies from your team" />
          )}
        </Panel>
      </Section>
    </div>
  );
}

// ------------------------------------------------------------------ AI agent

const creditsConfig = { credits: { label: "Credits", color: "var(--chart-1)" } } satisfies ChartConfig;

export function AiAgentReport() {
  const { range } = usePeriod();
  const [agent, setAgent] = useState<string | null>(null);
  const q = useAiAgentReport(range, agent);
  if (q.isError) return <Failed retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const { report: r, previous: p, agents } = q.data;
  const alone = (x: typeof r) => (x.chats ? x.aiOnly / x.chats : 0);
  return (
    <div className="flex flex-col gap-8">
      {agents.length > 1 ? (
        <SelectField
          size="sm"
          aria-label="AI agent"
          className="w-56"
          options={[
            { value: "all", label: "All AI agents" },
            ...agents.map((a) => ({ value: a.id, label: a.name })),
          ]}
          value={agent ?? "all"}
          onValueChange={(v) => setAgent(v === "all" ? null : v)}
        />
      ) : null}
      {!agents.length ? (
        <EmptyState
          icon={<Icon name="agent" />}
          title="No AI agent in this branch yet"
          description="Set one up and its work shows here: chats it answered, hand-overs and what it couldn't answer."
          action={
            <Link href="/agents" className="text-sm font-medium text-primary hover:underline">
              Set up an AI agent
            </Link>
          }
        />
      ) : (
        <>
          <StatGroup className="grid-cols-2">
            <Compared label="Chats it answered" value={count(r.chats)} now={r.chats} before={p.chats} />
            <Compared
              label="Answered without a person"
              value={percent(r.aiOnly, r.chats)}
              now={alone(r)}
              before={alone(p)}
            />
            <Compared
              label="Handed to your team"
              value={count(r.handedOver)}
              now={r.handedOver}
              before={p.handedOver}
              better="down"
            />
            <Compared
              label="Bookings it made"
              value={count(r.bookings)}
              now={r.bookings}
              before={p.bookings}
            />
            <Compared label="Replies it sent" value={count(r.replies)} now={r.replies} before={p.replies} />
            <Compared
              label="Calls it answered"
              value={count(r.calls.count)}
              now={r.calls.count}
              before={p.calls.count}
            />
            <Stat label="Minutes on calls" value={count(r.calls.minutes)} />
            <Compared
              label="Questions it couldn't answer"
              value={count(r.gaps.count)}
              now={r.gaps.count}
              before={p.gaps.count}
              better="down"
            />
          </StatGroup>

          <div className="grid gap-8 xl:grid-cols-2">
            <Section
              title="Why it handed over"
              description="The reasons it gave when passing a chat to your team."
            >
              <Panel padding="lg">
                {r.reasons.length ? (
                  <RankedBars data={r.reasons.map((x) => ({ label: x.reason, count: x.count }))} />
                ) : (
                  <NoData what="hand-overs" />
                )}
              </Panel>
            </Section>
            <Section title="AI credits used" description="Each reply uses credits; voice and calls use more.">
              <Panel padding="lg">
                {r.credits.some((d) => d.credits) ? (
                  <BarsByDay data={r.credits} config={creditsConfig} keys={["credits"]} />
                ) : (
                  <NoData what="credits used" />
                )}
              </Panel>
            </Section>
          </div>

          <Section
            title="Questions it couldn't answer"
            description="Still open. Answer them once in Improve and it knows next time."
            actions={
              <Link href="/agents?view=improve" className="text-sm font-medium text-primary hover:underline">
                Open Improve
              </Link>
            }
          >
            <Panel padding="none">
              {r.questions.length ? (
                <ul className="divide-y">
                  {r.questions.map((x) => (
                    <li
                      key={x.question}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                    >
                      <span className="min-w-0 truncate">{x.question}</span>
                      <Tag size="sm" tone="plain">
                        Asked {x.count}×
                      </Tag>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState
                  size="sm"
                  icon={<Icon name="check" />}
                  title="Nothing unanswered"
                  description="It found an answer every time in this period."
                />
              )}
            </Panel>
          </Section>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Campaigns

const broadcastStatus: Record<string, string> = {
  sending: "Sending",
  preparing: "Getting ready",
  paused: "Paused",
  scheduled: "Scheduled",
  completed: "Sent",
  stopped: "Stopped",
  failed: "Failed",
};

export function CampaignsReport() {
  const { range } = usePeriod();
  const q = useCampaignsReport(range);
  if (q.isError) return <Failed retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const { totals: t, previous: p } = q.data;
  const rate = (a: number, b: number) => (b ? a / b : 0);
  return (
    <div className="flex flex-col gap-8">
      <StatGroup className="grid-cols-2">
        <Compared label="Messages sent" value={count(t.sent)} now={t.sent} before={p.sent} />
        <Compared
          label="Delivered"
          value={percent(t.delivered, t.sent)}
          now={rate(t.delivered, t.sent)}
          before={rate(p.delivered, p.sent)}
        />
        <Compared
          label="Read"
          value={percent(t.read, t.sent)}
          now={rate(t.read, t.sent)}
          before={rate(p.read, p.sent)}
        />
        <Compared
          label="Replied"
          value={percent(t.replied, t.sent)}
          now={rate(t.replied, t.sent)}
          before={rate(p.replied, p.sent)}
        />
        <Compared
          label="Broadcasts sent"
          value={count(t.broadcasts)}
          now={t.broadcasts}
          before={p.broadcasts}
        />
        <Compared
          label="Failed to send"
          value={count(t.failed)}
          now={t.failed}
          before={p.failed}
          better="down"
        />
        <Compared
          label="Opted out"
          value={count(t.optOuts)}
          now={t.optOuts}
          before={p.optOuts}
          better="down"
        />
      </StatGroup>

      <Section title="Broadcasts" description="Each broadcast that started in this period.">
        <Panel padding="none">
          {q.data.broadcasts.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Broadcast</TableHead>
                  <TableHead className="text-right">Sent</TableHead>
                  <TableHead className="text-right">Delivered</TableHead>
                  <TableHead className="text-right">Read</TableHead>
                  <TableHead className="pr-4 text-right">Replied</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {q.data.broadcasts.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="pl-4">
                      <Link href={`/broadcasts/${b.id}`} className="flex min-w-0 flex-col hover:underline">
                        <span className="truncate font-medium">{b.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {broadcastStatus[b.status] ?? b.status}
                          {b.kind === "follow_up" ? " · follow-up" : ""}
                          {b.winner ? ` · ${b.winner} won the test` : ""}
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{count(b.sent)}</TableCell>
                    <TableCell className="text-right tabular-nums">{percent(b.delivered, b.sent)}</TableCell>
                    <TableCell className="text-right tabular-nums">{percent(b.read, b.sent)}</TableCell>
                    <TableCell className="pr-4 text-right tabular-nums">
                      {percent(b.replied, b.sent)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <NoData what="broadcasts" />
          )}
        </Panel>
      </Section>

      <Section title="Automations" description="How often each automation ran in this period.">
        <Panel padding="none">
          {q.data.automations.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-4">Automation</TableHead>
                  <TableHead className="text-right">Runs</TableHead>
                  <TableHead className="text-right">Finished</TableHead>
                  <TableHead className="pr-4 text-right">Failed</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {q.data.automations.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="pl-4">
                      <span className="flex items-center gap-2">
                        <span className="font-medium">{a.name}</span>
                        <Tag size="sm" tone={a.status === "live" ? "good" : "plain"} className="capitalize">
                          {a.status}
                        </Tag>
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{count(a.runs)}</TableCell>
                    <TableCell className="text-right tabular-nums">{count(a.completed)}</TableCell>
                    <TableCell className={cn("pr-4 text-right tabular-nums", a.failed && "text-destructive")}>
                      {count(a.failed)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <EmptyState
              size="sm"
              icon={<Icon name="automation" />}
              title="No automations yet"
              description="Automations you build show their runs here."
            />
          )}
        </Panel>
      </Section>
    </div>
  );
}

// ------------------------------------------------------------------ Compare

type Metric = {
  label: string;
  value: (t: Totals) => string;
  raw: (t: Totals) => number | null;
  better?: "up" | "down";
};

const metrics: Metric[] = [
  { label: "Conversations", value: (t) => count(t.conversations), raw: (t) => t.conversations },
  { label: "New contacts", value: (t) => count(t.newContacts), raw: (t) => t.newContacts },
  { label: "Answered by the AI agent alone", value: (t) => percent(t.aiOnly, t.conversations), raw: share },
  {
    label: "Hand-overs to the team",
    value: (t) => count(t.handoffs),
    raw: (t) => t.handoffs,
    better: "down",
  },
  {
    label: "Typical first reply",
    value: (t) => duration(t.replyMedianSec),
    raw: (t) => t.replyMedianSec,
    better: "down",
  },
  {
    label: "Slowest 10% waited",
    value: (t) => duration(t.replyP90Sec),
    raw: (t) => t.replyP90Sec,
    better: "down",
  },
  { label: "Messages from customers", value: (t) => count(t.messagesIn), raw: (t) => t.messagesIn },
  { label: "Messages you sent", value: (t) => count(t.messagesOut), raw: (t) => t.messagesOut },
  { label: "Bookings made", value: (t) => count(t.bookings), raw: (t) => t.bookings },
  { label: "Chats closed", value: (t) => count(t.closed), raw: (t) => t.closed },
];

export function BranchesReport() {
  const { range } = usePeriod();
  const q = useBranchesReport(range);
  if (q.isError) return <Failed retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const branches = q.data.branches;
  return (
    <Panel padding="none" className="overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">{periodLabel(range.from, range.to)}</TableHead>
            {branches.map((b) => (
              <TableHead key={b.id} className="pr-4 text-right">
                {b.name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {metrics.map((m) => (
            <TableRow key={m.label}>
              <TableCell className="pl-4 text-muted-foreground">{m.label}</TableCell>
              {branches.map((b) => (
                <TableCell key={b.id} className="pr-4 text-right font-medium tabular-nums">
                  {m.value(b.totals)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {branches.length === 1 ? (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground">
          You can see one branch. Branches you get access to show up here side by side.
        </p>
      ) : null}
    </Panel>
  );
}

/** This week so far against the same days last week. */
export function WeekCompareReport() {
  const week: Range = presetRange("week");
  const q = useOverview(week);
  if (q.isError) return <Failed retry={() => q.refetch()} />;
  if (!q.data) return <Loading />;
  const { totals: t, previous: p } = q.data;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        {periodLabel(week.from, week.to)}, against the same days last week.
      </p>
      <Panel padding="none">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="pl-4" />
              <TableHead className="text-right">This week</TableHead>
              <TableHead className="text-right">Last week</TableHead>
              <TableHead className="pr-4 text-right">Change</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {metrics.map((m) => {
              const c = change(m.raw(t), m.raw(p), { better: m.better });
              return (
                <TableRow key={m.label}>
                  <TableCell className="pl-4 text-muted-foreground">{m.label}</TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{m.value(t)}</TableCell>
                  <TableCell className="text-right tabular-nums">{m.value(p)}</TableCell>
                  <TableCell
                    className={cn(
                      "pr-4 text-right text-sm",
                      c?.trend === "up"
                        ? "text-good"
                        : c?.trend === "down"
                          ? "text-destructive"
                          : "text-muted-foreground",
                    )}
                  >
                    {c ? c.note.replace(" on the period before", "") : "—"}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Panel>
    </div>
  );
}
