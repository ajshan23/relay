"use client";

import {
  billingDiscounts,
  featureNames,
  isUnlimited,
  type PlanFeatures,
  plans,
  planWith,
} from "@relay/core/plans";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { Panel, Section } from "@relay/ui/components/section";
import { Tag } from "@relay/ui/components/tag";
import { Button } from "@relay/ui/ui/button";
import { Progress } from "@relay/ui/ui/progress";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { ApiError } from "@/lib/api";
import { type PlanUsage, planSummary, pricingUrl, usePlanUsage } from "./plan";
import { formatBytes, StorageSettings } from "./storage-settings";

/*
 * Settings → Plan & usage: the business's plan, how much of each limit it uses, what the plan
 * includes, and the storage detail. Changing plan goes through the pricing page for now (payments
 * come later; Relay's team sets the plan).
 */

const periodWords = { m: "monthly", q: "quarterly", y: "yearly" } as const;
const currencySymbol = { usd: "$", aed: "AED ", eur: "€", gbp: "£" } as const;

export function PlanSettings() {
  const q = usePlanUsage();
  if (q.isError)
    return (
      <EmptyState
        icon={<Icon name="alert" />}
        title="Couldn't load your plan"
        description={q.error instanceof ApiError ? q.error.message : "Something went wrong. Try again."}
        action={<Button onClick={() => q.refetch()}>Try again</Button>}
      />
    );
  return (
    <div className="flex flex-col gap-8">
      {q.data ? <PlanCard data={q.data} /> : <Skeleton className="h-36 w-full" />}
      {q.data ? <UsageBars data={q.data} /> : <Skeleton className="h-64 w-full" />}
      {q.data ? <Included data={q.data} /> : null}
      <StorageSettings title="Storage" />
    </div>
  );
}

function PlanCard({ data }: { data: PlanUsage }) {
  const { plan, billingPeriod, currency } = data;
  const def = plans[plan.key];
  const monthly = def.price ? Math.round(def.price[currency] * (1 - billingDiscounts[billingPeriod])) : null;
  const tone = plan.status === "expired" ? "danger" : plan.status === "trialing" ? "primary" : "good";
  const statusWord = plan.status === "expired" ? "Ended" : plan.status === "trialing" ? "Trial" : "Active";
  return (
    <Section
      title="Plan"
      description="What your business pays for and what it includes. All branches share one plan."
    >
      <Panel padding="lg" className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-2xl font-semibold tracking-tight">{plan.name}</span>
            <Tag size="sm" tone={tone}>
              {statusWord}
            </Tag>
          </div>
          {plan.status !== "active" || plan.endsAt ? (
            <p className="text-sm text-muted-foreground">{planSummary(plan)}</p>
          ) : null}
          {monthly !== null && plan.status !== "trialing" ? (
            <p className="text-sm text-muted-foreground">
              {currencySymbol[currency]}
              {monthly.toLocaleString("en-US")} a month, billed {periodWords[billingPeriod]}
            </p>
          ) : null}
          {plan.status === "expired" ? (
            <p className="text-sm text-destructive">
              Your inbox, replies and calls keep working. The AI agent, broadcasts and adding anything new are
              paused until you choose a plan.
            </p>
          ) : null}
        </div>
        <Button asChild>
          <a href={pricingUrl} target="_blank" rel="noreferrer">
            {plan.status === "trialing" || plan.status === "expired" ? "Choose a plan" : "Change plan"}
            <Icon name="external" size="sm" />
          </a>
        </Button>
      </Panel>
    </Section>
  );
}

type Row = { label: string; used: number; limit: number; note?: string; format?: (n: number) => string };

function UsageBars({ data }: { data: PlanUsage }) {
  const { plan, usage, credits } = data;
  const L = plan.limits;
  const rows: Row[] = [
    {
      label: "AI credits this month",
      used: credits.used,
      limit: credits.allowance + credits.bought,
      note: credits.bought
        ? `${credits.allowance.toLocaleString("en-US")} included + ${credits.bought.toLocaleString("en-US")} bought (bought credits never expire)`
        : "A text reply uses 1 credit, a voice reply 2 more, and the AI on a call 8 a minute.",
    },
    { label: "WhatsApp numbers", used: usage.numbers, limit: L.numbers },
    { label: "Branches", used: usage.branches, limit: L.branches },
    {
      label: "Team members",
      used: usage.members,
      limit: L.members,
      note: "Includes invitations not yet accepted.",
    },
    { label: "AI agents", used: usage.aiAgents, limit: L.aiAgents },
    { label: "Live automations", used: usage.liveAutomations, limit: L.liveAutomations },
    {
      label: "Broadcast recipients this month",
      used: usage.broadcastRecipients,
      limit: L.broadcastRecipients,
    },
    {
      label: "Storage",
      used: usage.storageBytes,
      limit: L.storageGB * 1024 ** 3,
      format: formatBytes,
    },
  ];
  return (
    <Section title="Usage" description="Monthly allowances start again on the 1st of each month.">
      <Panel padding="none" className="divide-y">
        {rows.map((r) => (
          <UsageRow key={r.label} row={r} />
        ))}
      </Panel>
    </Section>
  );
}

function UsageRow({ row }: { row: Row }) {
  const fmt = row.format ?? ((n: number) => n.toLocaleString("en-US"));
  const unlimited = isUnlimited(row.limit);
  const share = unlimited || row.limit <= 0 ? (row.used > 0 && row.limit <= 0 ? 1 : 0) : row.used / row.limit;
  const tone = share >= 1 ? "text-destructive" : share >= 0.8 ? "text-warning" : "text-muted-foreground";
  return (
    <div className="flex flex-col gap-2 px-5 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{row.label}</span>
        <span className={`tabular-nums ${tone}`}>
          {fmt(row.used)} of {unlimited ? "unlimited" : fmt(row.limit)}
        </span>
      </div>
      {unlimited ? null : (
        <Progress
          value={Math.min(100, share * 100)}
          aria-label={row.label}
          className={share >= 1 ? "h-1.5 bg-destructive/20 [&>div]:bg-destructive" : "h-1.5"}
        />
      )}
      {row.note ? <p className="text-xs text-muted-foreground">{row.note}</p> : null}
    </div>
  );
}

const featureOrder: (keyof PlanFeatures)[] = [
  "voiceReplies",
  "aiCalls",
  "callRecording",
  "googleIntegrations",
  "ownTools",
  "customRoles",
];

function Included({ data }: { data: PlanUsage }) {
  const { plan } = data;
  return (
    <Section
      title="Included"
      description="Features beyond the inbox, broadcasts, automations and the AI agent."
    >
      <Panel padding="none" className="divide-y">
        {featureOrder.map((f) => {
          const on = plan.features[f];
          return (
            <div key={f} className="flex items-center gap-3 px-5 py-3 text-sm">
              <Icon
                name={on ? "check" : "lock"}
                size="sm"
                className={on ? "text-good" : "text-muted-foreground"}
              />
              <span className={on ? "flex-1" : "flex-1 text-muted-foreground"}>{featureNames[f]}</span>
              {on ? null : (
                <Tag size="sm" tone="plain">
                  From {planWith(f).name}
                </Tag>
              )}
            </div>
          );
        })}
      </Panel>
    </Section>
  );
}
