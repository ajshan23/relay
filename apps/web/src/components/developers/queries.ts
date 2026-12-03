"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

/** A developer key for one WhatsApp number (Settings → Developers). The key itself is shown once. */
export type ApiKey = {
  id: string;
  name: string;
  /** The key's first characters, e.g. "rly_live_Ab3x". */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdBy: string | null;
  channelAccountId: string;
  channelName: string;
  channelPhone: string | null;
  /** WhatsApp's phone number id: the {phone-number-id} in the send path. */
  phoneNumberId: string;
  wabaId: string | null;
  channelStatus: string;
};

const keys = { all: ["developer-keys"] as const };

export function useApiKeys() {
  return useQuery({
    queryKey: keys.all,
    queryFn: () => api<{ keys: ApiKey[]; baseUrl: string }>("/developers/keys"),
  });
}

export function useApiKeyActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: keys.all });
  return {
    create: useMutation({
      mutationFn: (body: { channelAccountId: string; name: string }) =>
        api<{ key: { id: string; name: string; prefix: string }; secret: string }>("/developers/keys", {
          method: "POST",
          json: body,
        }),
      onSettled: refresh,
    }),
    revoke: useMutation({
      mutationFn: (id: string) => api(`/developers/keys/${id}`, { method: "DELETE" }),
      onSettled: refresh,
    }),
  };
}
