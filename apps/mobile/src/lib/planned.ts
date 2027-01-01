import type { PlannedMessage } from "@relay/core/inbox-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { keys, type Outgoing } from "./inbox";

/** Replies that go out later. The server sends them, so this phone may be off by then. */

/** Only for who may reply in the chat. Refreshed with the chat itself (lib/live.tsx). */
export function usePlanned(id: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.planned(id),
    queryFn: async ({ signal }) =>
      (await api<{ planned: PlannedMessage[] }>(`/conversations/${id}/planned`, { signal })).planned,
    enabled,
  });
}

export type Later = { at: Date; onlyIfSilent: boolean };

/** Keeps one message for later. */
export function usePlan(id: string, { email }: { email: boolean }) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ text, uploads, replyTo, template, later }: Outgoing & { later: Later }) =>
      api<{ id: string }>(`/conversations/${id}/planned`, {
        method: "POST",
        json: {
          sendAt: later.at.toISOString(),
          onlyIfSilent: later.onlyIfSilent || undefined,
          ...(email
            ? {
                email: {
                  text: text || undefined,
                  uploadIds: uploads.length ? uploads.map((u) => u.id) : undefined,
                },
              }
            : {
                reply: {
                  text: text || undefined,
                  uploadId: uploads[0]?.id,
                  voice: uploads[0]?.voice || undefined,
                  replyToMessageId: replyTo?.id,
                  templateId: template?.template.id,
                  values: template?.values,
                },
              }),
        },
      }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.planned(id) }),
  });
}

export type PlanChange = { plan: string; change: { sendAt: string } | { now: true } | "remove" };

/** Another time, now, or not at all. */
export function useChangePlan(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ plan, change }: PlanChange) =>
      change === "remove"
        ? api(`/conversations/${id}/planned/${plan}`, { method: "DELETE" })
        : api(`/conversations/${id}/planned/${plan}`, { method: "PATCH", json: change }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.planned(id) }),
  });
}
