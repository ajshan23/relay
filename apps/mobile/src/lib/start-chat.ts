import type { ChannelSummary } from "@relay/core/inbox-types";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { keys, query } from "./inbox";

/** Starting a chat from the phone. Relay finds or makes the contact and the chat, so nobody gets a second one. */

export function useStartableChannels(branch: string, allowed: boolean) {
  return useQuery({
    queryKey: ["inbox", "channels"],
    queryFn: async () => (await api<{ channels: ChannelSummary[] }>("/channels")).channels,
    enabled: allowed,
    staleTime: 60_000,
    select: (all) =>
      all.filter(
        (c) =>
          (c.type === "whatsapp" || c.type === "email") && c.status === "active" && c.branchId === branch,
      ),
  });
}

export type FoundContact = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  channels: { type: string; username: string | null }[];
};

/** Contacts of this branch by name, number or email; without words, the ones who wrote last. */
export function useFindContacts(branch: string, q: string, allowed: boolean) {
  return useQuery({
    queryKey: ["contacts", branch, "find", q],
    queryFn: async () =>
      (
        await api<{ contacts: FoundContact[] }>(`/contacts/query${query({ branch })}`, {
          method: "POST",
          json: {
            filter: { match: "all", rules: [] },
            sort: { field: "lastMessageAt", dir: "desc" },
            q,
            page: 1,
            pageSize: 20,
          },
        })
      ).contacts,
    enabled: allowed && !!branch,
    placeholderData: keepPreviousData,
  });
}

export function useStartChat(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (to: {
      channelAccountId: string;
      contactId?: string;
      phone?: string;
      email?: string;
    }) =>
      (
        await api<{ conversationId: string }>(`/conversations/start${query({ branch })}`, {
          method: "POST",
          json: to,
        })
      ).conversationId,
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.all }),
  });
}
