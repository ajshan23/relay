import type { StarredMessage } from "@relay/core/inbox-types";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { type Chat, setStar } from "./chat-cache";
import { keys, query } from "./inbox";

/** Starred messages: this person's own, to find something again. Teammates and customers don't see them. */

const starKeys = ["stars"] as const;

/** In one chat, or in every chat they can see. */
export function useStars(chat?: string) {
  return useInfiniteQuery({
    queryKey: [...starKeys, chat ?? "all"],
    queryFn: ({ pageParam }) =>
      api<{ stars: StarredMessage[]; nextBefore: string | null }>(
        `/stars${query({ chat, before: pageParam })}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
}

/** Stars a message of a chat, or takes the star away. It shows at once. */
export function useStar(chat: string) {
  const qc = useQueryClient();
  const key = keys.messages(chat);
  return useMutation({
    mutationFn: ({ messageId, starred }: { messageId: string; starred: boolean }) =>
      api(`/stars/${messageId}`, { method: starred ? "PUT" : "DELETE" }),
    onMutate: ({ messageId, starred }) =>
      void qc.setQueryData<Chat>(key, (c) => c && setStar(c, messageId, starred)),
    onError: (_err, { messageId, starred }) =>
      qc.setQueryData<Chat>(key, (c) => c && setStar(c, messageId, !starred)),
    onSettled: () => qc.invalidateQueries({ queryKey: starKeys }),
  });
}
