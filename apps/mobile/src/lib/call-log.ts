import type { CallEntry } from "@relay/core/inbox-types";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { api } from "./api";
import type { CallInfo } from "./call-machine";
import { type Kept, stillComing } from "./call-words";
import { keys, query } from "./inbox";

/** Past calls, and what was kept of one. */

export function useCallLog(branch: string, show: "all" | "missed") {
  return useInfiniteQuery({
    queryKey: keys.callLog(branch, show),
    queryFn: ({ pageParam, signal }) =>
      api<{ calls: CallEntry[]; nextBefore: string | null }>(
        `/calls${query({ branch, show, before: pageParam })}`,
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
    enabled: !!branch,
  });
}

export type CallDetail = CallInfo & {
  messageId: string | null;
  durationSec: number | null;
  answeredBy: { id: string; name: string | null } | null;
  agentName: string | null;
};

/** Who talked, from one call as `/calls/:id` has it. */
export const talker = (c: CallDetail): CallEntry["by"] =>
  c.answeredBy
    ? { id: c.answeredBy.id, name: c.answeredBy.name ?? "A teammate" }
    : c.agentName
      ? { id: null, name: c.agentName }
      : null;

export const useCall = (id: string) =>
  useQuery({
    queryKey: keys.call(id),
    queryFn: async ({ signal }) => (await api<{ call: CallDetail }>(`/calls/${id}`, { signal })).call,
  });

/** WhatsApp sends the recording and its text about a minute after the call: asked again until both are here. */
export const useKept = (id: string) =>
  useQuery({
    queryKey: [...keys.call(id), "kept"],
    queryFn: ({ signal }) => api<Kept>(`/calls/${id}/details`, { signal }),
    refetchInterval: (q) => (q.state.data && stillComing(q.state.data) ? 15_000 : false),
  });
