import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { keys, query, refreshNewest } from "./inbox";

/** The branch's catalogue, to send something from it in a chat. Changing it is for the website. */

export type Item = {
  id: string;
  title: string;
  priceText: string | null;
  primaryMediaId: string | null;
  details: string[];
};

export type Category = { id: string; name: string; parentId: string | null };

/** The button a customer gets under an item. */
export type ItemAction = "order" | "book" | "none";

/** As many as WhatsApp puts next to each other. */
export const MOST_ITEMS = 10;

/** Where an item's small photo is. */
export const itemPhoto = (branch: string, media: string) =>
  `/api/catalog/media/${media}/file?branch=${encodeURIComponent(branch)}&preview=1`;

export function useItems(branch: string, q: string, category: string | null) {
  return useQuery({
    queryKey: ["catalog", branch, "search", q, category],
    queryFn: async () =>
      (
        await api<{ items: Item[] }>(
          `/catalog/search${query({ branch, q, categoryId: category, limit: "30" })}`,
        )
      ).items,
    enabled: !!branch,
    placeholderData: keepPreviousData,
  });
}

export function useCategories(branch: string) {
  return useQuery({
    queryKey: ["catalog", branch, "categories"],
    queryFn: async () => (await api<{ categories: Category[] }>(`/catalog${query({ branch })}`)).categories,
    enabled: !!branch,
    staleTime: 60_000,
  });
}

/** Sends items as the AI agent would: a card, cards next to each other, or a list. */
export function useSendItems(chat: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (json: { itemIds: string[]; text?: string; action: ItemAction }) =>
      api(`/conversations/${chat}/send-items`, { method: "POST", json }),
    onSuccess: () => {
      void refreshNewest(qc, chat);
      void qc.invalidateQueries({ queryKey: keys.lists() });
    },
  });
}
