import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { query } from "./inbox";

/** Saved answers, the website's: for one branch or the whole business. */

export type QuickReply = {
  id: string;
  /** What "/" and some letters find. */
  shortcut: string;
  title: string;
  body: string;
  /** Null: every branch has it. */
  branchId: string | null;
};
export type QuickReplyWords = Omit<QuickReply, "id">;

const key = (branch: string) => ["quick-replies", branch] as const;

export function useQuickReplies(branch: string, enabled: boolean) {
  return useQuery({
    queryKey: key(branch),
    queryFn: async () =>
      (await api<{ quickReplies: QuickReply[] }>(`/quick-replies${query({ branch })}`)).quickReplies,
    enabled: enabled && !!branch,
    staleTime: 60_000,
  });
}

/** Saves a new one, or changes the one with this id. */
export function useSaveQuickReply(branch: string, id: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (words: QuickReplyWords) =>
      api(`/quick-replies${id ? `/${id}` : ""}${query({ branch })}`, {
        method: id ? "PATCH" : "POST",
        json: words,
      }),
    // One for every branch shows up in the others too.
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quick-replies"] }),
  });
}

export function useDeleteQuickReply(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/quick-replies/${id}${query({ branch })}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["quick-replies"] }),
  });
}
