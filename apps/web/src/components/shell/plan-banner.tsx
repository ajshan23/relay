"use client";

import { cn } from "@relay/ui/lib/utils";
import { Button } from "@relay/ui/ui/button";
import { X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { daysUntil, usePlan } from "@/components/settings/plan";

/**
 * A line across the top of the app when the free trial ends within 3 days or the plan has ended.
 * The trial warning can be closed for this visit; the ended one stays until a plan is chosen.
 */
export function PlanBanner() {
  const plan = usePlan();
  const [closed, setClosed] = useState(false);
  if (!plan) return null;
  const expired = plan.status === "expired";
  const days = plan.status === "trialing" ? daysUntil(plan.endsAt) : null;
  if (!expired && (days === null || days > 3 || closed)) return null;
  const text = expired
    ? plan.key === "trial"
      ? "Your free trial has ended. Your inbox still works, but the AI agent and broadcasts are paused."
      : `Your ${plan.name} plan has ended. Your inbox still works, but the AI agent and broadcasts are paused.`
    : days === 0
      ? "Your free trial ends today."
      : `Your free trial ends in ${days} ${days === 1 ? "day" : "days"}.`;
  return (
    <div
      role="status"
      className={cn(
        "flex shrink-0 items-center gap-3 border-b px-4 py-2 text-sm",
        expired ? "border-destructive/30 bg-destructive/10" : "border-primary/20 bg-primary/10",
      )}
    >
      <p className="min-w-0 flex-1">{text}</p>
      <Button asChild size="sm" variant={expired ? "default" : "outline"}>
        <Link href="/settings/plan">Choose a plan</Link>
      </Button>
      {expired ? null : (
        <button
          type="button"
          aria-label="Close"
          onClick={() => setClosed(true)}
          className="rounded-md p-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  );
}
