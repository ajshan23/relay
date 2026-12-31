"use client";

import { bookingTimeLabel } from "@relay/core/bookings";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { Stat, StatGroup } from "@relay/ui/components/stat";
import { Tag } from "@relay/ui/components/tag";
import { Button } from "@relay/ui/ui/button";
import { Progress } from "@relay/ui/ui/progress";
import Link from "next/link";
import { useChannels } from "@/components/inbox/queries";
import { count, percent } from "@/components/insights/format";
import { ConnectChannel } from "@/components/settings/connect-channel";
import { ChatRow } from "./chat-lists";
import type { Today } from "./queries";

/*
 * Today → Everything: the numbers that matter right now, the customers waiting longest, today's
 * bookings, what the AI agent did today and the broadcasts going out.
 */

const bookingStatus: Record<
  string,
  { label: string; tone: "plain" | "good" | "warning" | "danger" | "primary" }
> = {
  booked: { label: "Booked", tone: "primary" },
  confirmed: { label: "Confirmed", tone: "good" },
  arrived: { label: "Arrived", tone: "good" },
  no_show: { label: "No-show", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "danger" },
};

const broadcastStatus: Record<string, string> = {
  sending: "Sending",
  preparing: "Getting ready",
  paused: "Paused",
  scheduled: "Scheduled",
  completed: "Sent",
  stopped: "Stopped",
  failed: "Failed",
};

function StatLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className="rounded-xl outline-none transition-shadow hover:shadow-md focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      {children}
    </Link>
  );
}

export function Everything({ data }: { data: Today }) {
  const channels = useChannels();
  const noChannels = channels.data?.length === 0;
  const c = data.counts;
  const m = data.mira;
  return (
    <div className="flex flex-col gap-8">
      <StatGroup className="grid-cols-2 lg:grid-cols-5">
        <StatLink href="/today?view=waiting-for-you">
          <Stat
            value={count(c.waiting)}
            label="Waiting for you"
            note={c.waiting ? "Customers waiting for a person" : "No one is waiting"}
            className="h-full"
          />
        </StatLink>
        <StatLink href="/today?view=mira-is-handling">
          <Stat
            value={count(c.handling)}
            label="Mira is handling"
            note="Chats it's answering now"
            className="h-full"
          />
        </StatLink>
        <StatLink href="/today?view=handled">
          <Stat
            value={count(c.handled)}
            label="Handled today"
            note="Finished by the AI agent or closed"
            className="h-full"
          />
        </StatLink>
        <Stat
          value={count(c.bookings)}
          label="Bookings today"
          note={m.bookings ? `${m.bookings} made by the AI agent today` : "On the calendar for today"}
        />
        <StatLink href="/conversations?view=mentions">
          <Stat
            value={count(c.mentions)}
            label="Your mentions"
            note="Notes where a teammate asked you"
            className="h-full"
          />
        </StatLink>
      </StatGroup>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Section
          title="Waiting longest"
          description="Customers waiting for a person, the longest first."
          actions={
            data.waiting.length > 5 ? (
              <Button asChild size="sm" variant="ghost">
                <Link href="/today?view=waiting-for-you">
                  See all {data.waiting.length}
                  <Icon name="chevronRight" size="sm" />
                </Link>
              </Button>
            ) : null
          }
        >
          <Panel padding="none">
            {data.waiting.length ? (
              <ul className="divide-y">
                {data.waiting.slice(0, 5).map((chat) => (
                  <ChatRow key={chat.id} chat={chat} kind="waiting" />
                ))}
              </ul>
            ) : (
              <EmptyState
                size="sm"
                icon={<Icon name={noChannels ? "conversations" : "check"} />}
                title={noChannels ? "No customers here yet" : "No one is waiting"}
                description={
                  noChannels
                    ? "Connect WhatsApp, your email or your website, and people waiting for you show up here."
                    : "Every customer has had an answer. Nice work."
                }
                action={noChannels ? <ConnectChannel size="sm" /> : null}
              />
            )}
          </Panel>
        </Section>

        <div className="flex flex-col gap-8">
          <Section
            title="AI agent today"
            description="What it answered on its own and what it passed to you."
          >
            <Panel padding="none" className="divide-y">
              <MiraRow label="Chats it answered" value={count(m.chats)} />
              <MiraRow
                label="Answered without a person"
                value={percent(m.aiOnly, m.chats)}
                hint={m.chats ? `${m.aiOnly} of ${m.chats}` : undefined}
              />
              <MiraRow label="Handed to your team" value={count(m.handedOver)} />
              <MiraRow
                label="Questions it couldn't answer"
                value={count(m.questions)}
                action={
                  m.questions ? (
                    <Button asChild size="xs" variant="link" className="h-auto p-0">
                      <Link href="/agents?view=improve">Teach it</Link>
                    </Button>
                  ) : null
                }
              />
            </Panel>
          </Section>

          <Section
            title="Today's bookings"
            description={`${data.bookings.length ? count(data.bookings.length) : "No"} on the calendar.`}
          >
            <Panel padding="none">
              {data.bookings.length ? (
                <ul className="divide-y">
                  {data.bookings.slice(0, 8).map((b) => (
                    <li key={b.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                      <span className="w-14 shrink-0 font-medium tabular-nums">
                        {bookingTimeLabel(new Date(b.startsAt), data.timezone).split(", ").pop()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{b.contactName ?? "Customer"}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {b.title}
                          {b.bookedBy === "ai" ? " · booked by the AI agent" : ""}
                        </span>
                      </span>
                      <Tag size="sm" tone={bookingStatus[b.status]?.tone ?? "plain"}>
                        {bookingStatus[b.status]?.label ?? b.status}
                      </Tag>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState
                  size="sm"
                  icon={<Icon name="calendar" />}
                  title="No bookings today"
                  description="Bookings the AI agent or your team make show up here."
                />
              )}
            </Panel>
          </Section>

          {data.broadcasts.length ? (
            <Section title="Broadcasts" description="Going out now, scheduled, or sent today.">
              <Panel padding="none">
                <ul className="divide-y">
                  {data.broadcasts.map((b) => (
                    <li key={b.id}>
                      <Link
                        href={`/broadcasts/${encodeURIComponent(b.id)}`}
                        className="flex flex-col gap-1.5 px-4 py-3 text-sm hover:bg-muted/60"
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium">{b.name}</span>
                          <Tag size="sm" tone={b.status === "sending" ? "primary" : "plain"}>
                            {broadcastStatus[b.status] ?? b.status}
                          </Tag>
                        </span>
                        {b.total ? (
                          <>
                            <Progress
                              value={Math.min(100, (b.sent / b.total) * 100)}
                              className="h-1.5"
                              aria-label={`${b.name} progress`}
                            />
                            <span className="text-xs text-muted-foreground">
                              {count(b.sent)} of {count(b.total)} sent · {count(b.read)} read ·{" "}
                              {count(b.replied)} replied
                            </span>
                          </>
                        ) : null}
                      </Link>
                    </li>
                  ))}
                </ul>
              </Panel>
            </Section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function MiraRow({
  label,
  value,
  hint,
  action,
}: {
  label: string;
  value: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex items-center gap-2">
        {action}
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        <span className="font-semibold tabular-nums">{value}</span>
      </span>
    </div>
  );
}
