"use client";

import { featureNames, type PlanFeatures, type PlanLimits, planWith } from "@relay/core/plans";
import { Tag } from "@relay/ui/components/tag";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { MePlan } from "@/lib/api";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";

/*
 * The business's plan in the web app: what it includes, how much is used, and the "Available on
 * Growth" locks shown on switches the plan doesn't cover. The API always decides; this only explains
 * a refusal before anyone hits it.
 */

/** Where people choose or change a plan (payments come later, so this is the public pricing page). */
export const pricingUrl = process.env.NEXT_PUBLIC_PRICING_URL ?? "https://relay.operium.pro/pricing";

export type PlanUsage = {
  plan: MePlan;
  billingPeriod: "m" | "q" | "y";
  currency: "usd" | "aed" | "eur" | "gbp";
  usage: Record<Exclude<keyof PlanLimits, "aiCredits" | "storageGB">, number> & { storageBytes: number };
  credits: { used: number; allowance: number; left: number; bought: number };
};

export const planUsageKey = ["settings", "plan"] as const;

export function usePlanUsage() {
  return useQuery({
    queryKey: planUsageKey,
    queryFn: () => api<PlanUsage>("/settings/plan"),
    staleTime: 30_000,
  });
}

/** The plan from /api/me, or null on an older API. */
export function usePlan(): MePlan | null {
  return useMe().me.plan ?? null;
}

/**
 * Whether the business's plan includes a feature, and if not the plan that does ("Growth").
 * An expired plan includes nothing new.
 */
export function usePlanFeature(feature: keyof PlanFeatures): {
  on: boolean;
  needs: string;
  expired: boolean;
} {
  const plan = usePlan();
  if (!plan) return { on: true, needs: "", expired: false };
  const expired = plan.status === "expired";
  return { on: plan.features[feature] && !expired, needs: planWith(feature).name, expired };
}

/**
 * "Available on Growth" next to a switch or button the plan doesn't include, linking to the plan
 * page. Renders nothing when the plan includes it.
 */
export function PlanLock({ feature, className }: { feature: keyof PlanFeatures; className?: string }) {
  const { on, needs, expired } = usePlanFeature(feature);
  if (on) return null;
  return (
    <Link
      href="/settings/plan"
      className={className}
      title={
        expired
          ? `${featureNames[feature]} needs an active plan.`
          : `${featureNames[feature]} ${featureNames[feature].endsWith("s") ? "are" : "is"} available from the ${needs} plan.`
      }
    >
      <Tag size="sm" tone="primary" icon="lock">
        {expired ? "Needs an active plan" : `Available on ${needs}`}
      </Tag>
    </Link>
  );
}

const DAY = 86_400_000;

/** Whole days until a date (0 when it's today or past). */
export function daysUntil(iso: string | null, now = Date.now()): number | null {
  if (!iso) return null;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / DAY));
}

export function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** "Growth plan, paid until 3 Jan 2027" or "Free trial, 9 days left". */
export function planSummary(plan: MePlan): string {
  if (plan.status === "expired")
    return plan.key === "trial" ? "Your free trial has ended" : `Your ${plan.name} plan has ended`;
  if (plan.status === "trialing") {
    const d = daysUntil(plan.endsAt);
    return d === null
      ? "Free trial"
      : `Free trial, ${d === 0 ? "ends today" : `${d} ${d === 1 ? "day" : "days"} left`}`;
  }
  return plan.endsAt ? `${plan.name} plan, paid until ${formatDate(plan.endsAt)}` : `${plan.name} plan`;
}
