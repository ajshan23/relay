"use client";

import type { QueueHealth, SystemHealth } from "@relay/core/system-health";
import { SLOW_QUEUE_MS, urgentQueues } from "@relay/core/system-health";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { Tag } from "@relay/ui/components/tag";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@relay/ui/ui/table";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

/*
 * Relay admin: are messages moving? Each queue with how many wait and how long the oldest has waited,
 * as the worker measured it in the last 15 s.
 */

const names: Record<string, string> = {
  webhooks: "Messages and ticks coming in",
  outbox: "Replies going out",
  "outbox-bulk": "Broadcasts going out",
  media: "Photos, files and calls",
  signals: "Blue ticks and typing",
};

function howLong(ms: number) {
  if (ms < 1000) return "Under 1 s";
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

const isSlow = (q: QueueHealth) => urgentQueues.includes(q.name) && q.oldestMs > SLOW_QUEUE_MS;

export function SystemPanel() {
  const q = useQuery({
    queryKey: ["admin", "system"],
    queryFn: () => api<{ system: SystemHealth | null }>("/admin/system").then((r) => r.system),
    refetchInterval: 15_000,
  });
  const s = q.data;
  const slow = s?.queues.some(isSlow);

  return (
    <Section
      title="Message health"
      description="How long messages wait inside Relay. Updated every 15 seconds."
      actions={
        s ? <Tag tone={slow ? "danger" : "good"}>{slow ? "Messages are waiting" : "All moving"}</Tag> : null
      }
    >
      {q.isPending ? (
        <Skeleton className="h-56 w-full rounded-lg" />
      ) : q.isError ? (
        <EmptyState
          icon={<Icon name="alert" />}
          title="Couldn't load message health"
          description="Check your connection and try again."
          action={<Button onClick={() => q.refetch()}>Try again</Button>}
        />
      ) : !s ? (
        <EmptyState
          icon={<Icon name="alert" />}
          title="The worker isn't reporting"
          description="It hasn't checked in for a minute. New messages are stored, and go through when it's back."
        />
      ) : (
        <Panel padding="none" className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Queue</TableHead>
                <TableHead className="text-right">Waiting</TableHead>
                <TableHead className="text-right">Oldest</TableHead>
                <TableHead className="text-right">Working now</TableHead>
                <TableHead className="text-right">Trying later</TableHead>
                <TableHead className="text-right">Failed, 7 days</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.queues.map((x) => (
                <TableRow key={x.name}>
                  <TableCell className="font-medium">{names[x.name] ?? x.name}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {x.waiting.toLocaleString("en-US")}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {!x.waiting ? (
                      <span className="text-muted-foreground">None</span>
                    ) : isSlow(x) ? (
                      <Tag tone="danger" size="sm">
                        {howLong(x.oldestMs)}
                      </Tag>
                    ) : (
                      howLong(x.oldestMs)
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{x.working}</TableCell>
                  <TableCell className="text-right tabular-nums">{x.later.toLocaleString("en-US")}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {x.failed.toLocaleString("en-US")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="border-t px-4 py-3 text-[13px] text-muted-foreground">
            Database answers in {s.databaseMs === null ? "over 10 s" : `${s.databaseMs} ms`}.{" "}
            {s.redisMemory === null ? "" : `Queue memory ${Math.round(s.redisMemory * 100)}% full. `}
            Worker delay {s.busyMs} ms.
          </p>
        </Panel>
      )}
    </Section>
  );
}
