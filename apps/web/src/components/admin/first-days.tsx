"use client";

import { type BusinessFirstDay, type FirstDayEmail, furthest, howFar, mainPath } from "@relay/core/first-day";
import type { StartStep } from "@relay/core/learn";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { Button } from "@relay/ui/ui/button";
import { Progress } from "@relay/ui/ui/progress";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@relay/ui/ui/table";
import { useQuery } from "@tanstack/react-query";
import { duration, percent } from "@/components/insights/format";
import { formatDate } from "@/components/settings/plan";
import { api } from "@/lib/api";

/*
 * Relay admin: how far new businesses get on their first day, and how long each step takes them, so the
 * first day gets better from facts. Businesses from before the steps were noted aren't counted.
 */

type Business = BusinessFirstDay & {
  id: string;
  name: string;
  emails: Partial<Record<FirstDayEmail, string>>;
};

export function useFirstDays(enabled = true) {
  return useQuery({
    queryKey: ["admin", "first-days"],
    queryFn: () => api<{ since: string; businesses: Business[] }>("/admin/first-days"),
    enabled,
  });
}

export function FirstDaysPanel() {
  const q = useFirstDays();
  const all = q.data?.businesses ?? [];
  const since = q.data ? formatDate(q.data.since) : "";
  return (
    <Section
      title="First days"
      description={
        q.data
          ? `${all.length === 1 ? "1 business" : `${all.length} businesses`} joined since ${since}. This is how far they got, and the typical time since signing up.`
          : "How far new businesses get with setting up."
      }
    >
      {q.isPending ? (
        <Skeleton className="h-64 w-full rounded-lg" />
      ) : q.isError ? (
        <EmptyState
          icon={<Icon name="alert" />}
          title="Couldn't load first days"
          description="Check your connection and try again."
          action={<Button onClick={() => q.refetch()}>Try again</Button>}
        />
      ) : !all.length ? (
        <EmptyState
          size="sm"
          icon={<Icon name="insights" />}
          title="No new businesses yet"
          description={`Businesses that sign up from ${since} show here, step by step.`}
        />
      ) : (
        <Panel padding="none" className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Step</TableHead>
                <TableHead className="sm:w-2/5">Got this far</TableHead>
                <TableHead className="text-right">Typical time</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {howFar(all).map((r) => (
                <TableRow key={r.step}>
                  <TableCell className="font-medium">{r.label}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-3">
                      <Progress
                        aria-label={`${r.label}: ${r.reached} of ${all.length}`}
                        value={(r.reached / all.length) * 100}
                        className="hidden min-w-16 flex-1 sm:block"
                      />
                      <span className="shrink-0 tabular-nums sm:w-24 sm:text-right">
                        {r.reached}{" "}
                        <span className="text-muted-foreground">({percent(r.reached, all.length)})</span>
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {r.step === "joined"
                      ? ""
                      : r.typicalMs === null
                        ? "None yet"
                        : duration(r.typicalMs / 1000)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}
    </Section>
  );
}

/** The furthest step of a business, for the list. Empty for one from before steps were noted. */
export function FurthestStep({ id }: { id: string }) {
  const b = useFirstDays().data?.businesses.find((x) => x.id === id);
  if (!b) return null;
  return <span className="text-[13px] text-muted-foreground">{furthest(b).label}</span>;
}

const extras: Partial<Record<StartStep, string>> = {
  taught: "Taught her an answer",
  shared: "Someone opened the phone link",
  tested: "Tested on their WhatsApp number",
  chats_learned: "Kept an answer from old chats",
};

/** Everything one business did, in order, in its side panel. */
export function FirstDayTimeline({ id }: { id: string }) {
  const b = useFirstDays().data?.businesses.find((x) => x.id === id);
  if (!b) return null;
  const joined = Date.parse(b.joinedAt);
  const label = (s: StartStep) => extras[s] ?? mainPath.find((m) => m.step === s)?.label ?? s;
  const rows = [
    ...Object.entries(b.steps).map(([s, at]) => ({ what: label(s as StartStep), at })),
    ...(b.emails.reminder ? [{ what: "Sent the reminder email", at: b.emails.reminder }] : []),
    ...(b.emails.morning ? [{ what: "Sent the first morning email", at: b.emails.morning }] : []),
  ].sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  return (
    <Section title="First day" description="How long after signing up." as="h3">
      <Panel padding="none" className="divide-y">
        {rows.length ? (
          rows.map((r) => (
            <div key={r.what} className="flex items-center justify-between gap-3 px-4 py-2 text-[13px]">
              <span>{r.what}</span>
              <span className="shrink-0 text-muted-foreground tabular-nums">
                {duration(Math.max(0, Date.parse(r.at) - joined) / 1000)}
              </span>
            </div>
          ))
        ) : (
          <p className="px-4 py-3 text-[13px] text-muted-foreground">Signed up and nothing more yet.</p>
        )}
      </Panel>
    </Section>
  );
}
