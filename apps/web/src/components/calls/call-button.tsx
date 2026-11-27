"use client";

import { useConfirm } from "@relay/ui/components/confirm-dialog";
import { Icon } from "@relay/ui/components/icon";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@relay/ui/ui/tooltip";
import { useState } from "react";
import { useChannels } from "@/components/inbox/queries";
import { ApiError, api } from "@/lib/api";
import { CALL_START_EVENT, type CallStart } from "./calls";

type Permission = {
  canCall: boolean;
  canAsk: boolean;
  status?: "none" | "temporary" | "permanent";
  expiresAt?: string | null;
  reason: string | null;
};

/**
 * The chat header's Call button, on one-to-one chats whose WhatsApp number takes calls. WhatsApp only
 * lets a business call someone who allowed it: with permission it calls (the call bar takes over),
 * without it it offers to ask them ("Allow" / "Don't allow" in their chat).
 */
export function CallButton({
  conversationId,
  channelId,
  contactName,
}: {
  conversationId: string;
  channelId: string;
  contactName: string;
}) {
  const channels = useChannels();
  const [confirm, confirmElement] = useConfirm();
  const [busy, setBusy] = useState(false);
  const channel = channels.data?.find((c) => c.id === channelId);
  if (channel?.type !== "whatsapp" || !channel.settings?.calling) return null;

  const click = async () => {
    setBusy(true);
    try {
      const p = await api<Permission>(
        `/calls/permission?conversationId=${encodeURIComponent(conversationId)}`,
      );
      if (p.canCall) {
        window.dispatchEvent(
          new CustomEvent<CallStart>(CALL_START_EVENT, { detail: { conversationId, contactName } }),
        );
        return;
      }
      if (!p.canAsk) {
        notify.info(`You can't call ${contactName} yet`, { description: p.reason ?? undefined });
        return;
      }
      const ok = await confirm({
        title: `Ask ${contactName} for permission to call?`,
        description:
          "WhatsApp lets businesses call only people who allowed it. They get a message with Allow and Don't allow; you can call once they allow. You can ask once a day, twice a week.",
        confirmLabel: "Ask to call",
      });
      if (!ok) return;
      await api("/calls/ask", { method: "POST", json: { conversationId } });
      notify.success("Asked for permission to call", {
        description: "Their answer shows in the chat.",
      });
    } catch (err) {
      notify.error("Couldn't start the call", {
        description: err instanceof ApiError ? err.message : "Check your connection.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Call ${contactName} on WhatsApp`}
            disabled={busy}
            onClick={() => void click()}
          >
            <Icon name={busy ? "loading" : "phone"} className={busy ? "animate-spin" : undefined} />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Call on WhatsApp</TooltipContent>
      </Tooltip>
      {confirmElement}
    </>
  );
}
