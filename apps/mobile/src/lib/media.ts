import type { MediaItem } from "@relay/core/inbox-types";
import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "./api";
import { keys, query } from "./inbox";

/** Everything sent in one chat, or in all chats of a customer. */
export type MediaOf = { chat?: string; contact?: string };
export type MediaShow = "photos" | "files" | "links";

export function useMedia(of: MediaOf, show: MediaShow) {
  return useInfiniteQuery({
    queryKey: keys.media(of.chat ?? of.contact ?? "", show),
    queryFn: ({ pageParam, signal }) =>
      api<{ items: MediaItem[]; nextBefore: string | null }>(
        `/media${query({ chat: of.chat, contact: of.contact, show, before: pageParam })}`,
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
    enabled: !!(of.chat || of.contact),
  });
}
