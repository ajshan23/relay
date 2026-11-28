"use client";

import { EmptyState } from "@relay/ui/components/empty-state";
import { Icon } from "@relay/ui/components/icon";
import { PageHeader } from "@relay/ui/components/page-header";
import { useSearchParams } from "next/navigation";
import { useBranch } from "@/components/shell/branch-context";
import { useMe } from "@/lib/me";
import { PeriodPicker } from "./period";
import {
  AiAgentReport,
  BranchesReport,
  CampaignsReport,
  ConversationsReport,
  OverviewReport,
  WeekCompareReport,
} from "./reports";

/*
 * /insights: how the branch is doing. Reports (Overview, Conversations, AI agent, Campaigns) for a
 * period against the one before, and Compare (Branches side by side, this week and last).
 */

const views: Record<string, { title: string; description: string; period: boolean }> = {
  overview: {
    title: "Overview",
    description: "Conversations, the AI agent and your team at a glance, against the period before.",
    period: true,
  },
  conversations: {
    title: "Conversations",
    description: "Volume, reply times and how each teammate is doing.",
    period: true,
  },
  "ai-agent": {
    title: "AI agent",
    description: "What your AI agent answered, what it handed over, and what it still needs to learn.",
    period: true,
  },
  campaigns: {
    title: "Campaigns",
    description: "Broadcasts, opt-outs and automation runs.",
    period: true,
  },
  branches: {
    title: "Branches",
    description: "Your branches side by side for the same period.",
    period: true,
  },
  "this-week-and-last": {
    title: "This week and last",
    description: "This week so far against the same days last week.",
    period: false,
  },
};

export function InsightsPage() {
  const params = useSearchParams();
  const raw = params.get("view") ?? "overview";
  const view = raw in views ? raw : "overview";
  const meta = views[view] ?? views.overview;
  const { can } = useMe();
  const { branch } = useBranch();
  const allowed = can("reports.view", branch?.id);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pt-6 pb-16 sm:px-8">
      <PageHeader
        title={meta?.title ?? "Insights"}
        description={meta?.description}
        actions={allowed && meta?.period ? <PeriodPicker /> : null}
      />
      {!allowed ? (
        <EmptyState
          icon={<Icon name="lock" />}
          title="Ask a manager for access"
          description="Insights needs the See Insights permission in this branch."
        />
      ) : view === "conversations" ? (
        <ConversationsReport />
      ) : view === "ai-agent" ? (
        <AiAgentReport />
      ) : view === "campaigns" ? (
        <CampaignsReport />
      ) : view === "branches" ? (
        <BranchesReport />
      ) : view === "this-week-and-last" ? (
        <WeekCompareReport />
      ) : (
        <OverviewReport />
      )}
    </div>
  );
}
