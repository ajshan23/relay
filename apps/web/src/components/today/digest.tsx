"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { Stat, StatGroup } from "@relay/ui/components/stat";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import Link from "next/link";
import { change, count, duration, percent, periodLabel } from "@/components/insights/format";
import { ApiError } from "@/lib/api";
import { useDigest } from "./queries";

/*
 * Today → Look back: yesterday, or this week so far, against the same stretch just before. A short
 * read for the morning; Insights has the detail.
 */

export function DigestView({ period }: { period: "yesterday" | "week" }) {
  const q = useDigest(period);
  if (q.isError)
    return (
      <EmptyState
        icon={<Icon name={q.error instanceof ApiError && q.error.status === 403 ? "lock" : "alert"} />}
        title={
          q.error instanceof ApiError && q.error.status === 403
            ? "Ask a manager for access"
            : "Couldn't load this"
        }
        description={
          q.error instanceof ApiError && q.error.status === 403
            ? "Looking back needs the See Insights permission."
            : "Check your connection and try again."
        }
        action={
          q.error instanceof ApiError && q.error.status === 403 ? null : (
            <Button onClick={() => q.refetch()}>Try again</Button>
          )
        }
      />
    );
  if (!q.data)
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-56 w-full" />
      </div>
    );
  const d = q.data;
  const t = d.totals;
  const p = d.previous;
  const before = period === "yesterday" ? "the day before" : "the same days last week";
  const stat = (now: number, prev: number, better: "up" | "down" = "up") => {
    const c = change(now, prev, { better });
    return c ? { note: c.note.replace("the period before", before), trend: c.trend } : {};
  };
  const range = `?from=${d.period.from}&to=${d.period.to}`;
  return (
    <div className="flex flex-col gap-8">
      <p className="-mt-2 text-sm text-muted-foreground">
        {periodLabel(d.period.from, d.period.to)}, against{" "}
        {periodLabel(d.previousPeriod.from, d.previousPeriod.to)}.
      </p>
      <StatGroup className="grid-cols-2">
        <Stat
          value={count(t.conversations)}
          label="Conversations"
          {...stat(t.conversations, p.conversations)}
        />
        <Stat
          value={percent(t.aiOnly, t.conversations)}
          label="Answered by the AI agent alone"
          {...stat(
            t.conversations ? t.aiOnly / t.conversations : 0,
            p.conversations ? p.aiOnly / p.conversations : 0,
          )}
        />
        <Stat
          value={duration(t.replyMedianSec)}
          label="Typical reply time"
          {...(t.replyMedianSec !== null && p.replyMedianSec !== null
            ? stat(t.replyMedianSec, p.replyMedianSec, "down")
            : {})}
        />
        <Stat value={count(t.newContacts)} label="New contacts" {...stat(t.newContacts, p.newContacts)} />
        <Stat value={count(t.bookings)} label="Bookings made" {...stat(t.bookings, p.bookings)} />
        <Stat
          value={count(t.handoffs)}
          label="Hand-overs to your team"
          {...stat(t.handoffs, p.handoffs, "down")}
        />
        <Stat value={count(t.closed)} label="Chats closed" {...stat(t.closed, p.closed)} />
        <Stat
          value={count(d.broadcasts.replied)}
          label="Replies to broadcasts"
          note={d.broadcasts.sent ? `${count(d.broadcasts.sent)} messages sent` : "No broadcasts went out"}
        />
      </StatGroup>

      <div className="grid gap-8 lg:grid-cols-2">
        <Section title="Why chats were handed over" description="The reasons the AI agent gave.">
          <Panel padding="none">
            {d.reasons.length ? (
              <ul className="divide-y">
                {d.reasons.map((r) => (
                  <li key={r.reason} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className="min-w-0 truncate first-letter:uppercase">{r.reason}</span>
                    <span className="font-semibold tabular-nums">{count(r.count)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                size="sm"
                icon={<Icon name="check" />}
                title="No hand-overs"
                description="The AI agent didn't pass any chats to your team."
              />
            )}
          </Panel>
        </Section>
        <Section
          title="Questions it couldn't answer"
          description="Answer them once in Improve and it knows next time."
          actions={
            d.questions.length ? (
              <Button asChild size="sm" variant="ghost">
                <Link href="/agents?view=improve">
                  Improve
                  <Icon name="chevronRight" size="sm" />
                </Link>
              </Button>
            ) : null
          }
        >
          <Panel padding="none">
            {d.questions.length ? (
              <ul className="divide-y">
                {d.questions.map((r) => (
                  <li
                    key={r.question}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm"
                  >
                    <span className="min-w-0 truncate">{r.question}</span>
                    {r.count > 1 ? (
                      <span className="text-xs text-muted-foreground tabular-nums">asked {r.count}×</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                size="sm"
                icon={<Icon name="check" />}
                title="Nothing unanswered"
                description="The AI agent found an answer every time."
              />
            )}
          </Panel>
        </Section>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline" size="sm">
          <Link href={`/insights${range}`}>
            <Icon name="insights" size="sm" />
            Open in Insights
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link href={`/insights?view=ai-agent&${range.slice(1)}`}>AI agent report</Link>
        </Button>
      </div>
    </div>
  );
}
