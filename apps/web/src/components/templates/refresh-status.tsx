"use client";

import { Icon } from "@relay/ui/components/icon";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@relay/ui/ui/tooltip";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import { statusLook } from "./parts";
import { type Template, useRefreshStatus } from "./queries";

/**
 * Asks the channel for the template's status now, instead of waiting for its news. Only for templates
 * that were sent to a channel. `compact`: just the icon, for a row in the list.
 */
export function RefreshStatus({ template, compact }: { template: Template; compact?: boolean }) {
  const refresh = useRefreshStatus();
  if (!template.channels.some((c) => c.status !== "draft")) return null;

  function run() {
    const before = new Map(template.channels.map((c) => [c.channelId, c.status]));
    refresh.mutate(template.id, {
      onSuccess: ({ template: now, earlier }) => {
        if (earlier) {
          notify.info("Your last change isn't on the channel", {
            description:
              "The channel still has the earlier version, which is approved. Send your change again.",
          });
          return;
        }
        // A review that just ended has its own message (useReviewToasts).
        const ended = now.channels.some(
          (c) =>
            before.get(c.channelId) === "in_review" && (c.status === "ready" || c.status === "needs_changes"),
        );
        if (ended) return;
        const labels = [...new Set(now.channels.map((c) => statusLook[c.status].label))];
        const changed = now.channels.some((c) => before.get(c.channelId) !== c.status);
        notify.success(changed ? `Now: ${labels.join(", ")}` : `No change: ${labels.join(", ")}`);
      },
      onError: (err) =>
        notify.error("Couldn't check the status", {
          description: err instanceof ApiError ? err.message : "Check your connection.",
        }),
    });
  }

  const icon = <Icon name="refresh" className={cn(refresh.isPending && "motion-safe:animate-spin")} />;
  if (!compact)
    return (
      <Button variant="outline" size="sm" disabled={refresh.isPending} onClick={run}>
        {icon}
        Refresh status
      </Button>
    );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative z-10"
          aria-label={`Refresh status of ${template.name}`}
          disabled={refresh.isPending}
          onClick={run}
        >
          {icon}
        </Button>
      </TooltipTrigger>
      <TooltipContent>Refresh status</TooltipContent>
    </Tooltip>
  );
}
