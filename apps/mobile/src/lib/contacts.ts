import type { ContactFieldDef } from "@relay/core/contacts";
import { showUsername } from "@relay/core/inbox";
import type { ChannelSummary } from "@relay/core/inbox-types";
import { showPhone } from "@relay/core/phone";
import {
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";
import { api, Unreachable } from "./api";
import { uploadSheet } from "./files";
import { keys as inbox, query } from "./inbox";
import { type Known, type Person, toSheet } from "./phone-people";

/*
 * A branch's contacts, as on the website (apps/web/src/components/contacts). They belong to one branch, so every
 * call names it.
 */

export type ContactRow = {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  tagIds: string[];
  attributes: Record<string, unknown>;
  lastMessageAt: string | null;
  createdAt: string;
  source: string;
  channels: { type: string; phone: string | null; username: string | null; profileName: string | null }[];
};

type ContactPage = { contacts: ContactRow[]; total: number; totalCapped: boolean; hasMore: boolean };

export type Tag = { id: string; name: string; colour: string };

export type ContactsMeta = {
  fields: ContactFieldDef[];
  tags: Tag[];
  channels: { id: string; name: string; type: string }[];
  canEdit: boolean;
  /** Fields and tags. */
  canManage: boolean;
  canDelete: boolean;
  canImport: boolean;
};

export type ContactDetail = {
  contact: Omit<ContactRow, "channels">;
  identities: {
    id: string;
    channelType: string;
    phone: string | null;
    username: string | null;
    profileName: string | null;
  }[];
  notes: {
    id: string;
    body: string;
    createdAt: string;
    authorName: string | null;
    authorUserId: string | null;
  }[];
  lists: { id: string; name: string }[];
  conversations: {
    id: string;
    status: "open" | "closed";
    lastMessageAt: string | null;
    channelName: string;
  }[];
  optOuts: { channelAccountId: string | null; source: string; createdAt: string }[];
};

const keys = {
  branch: (branch: string) => ["contacts", branch] as const,
  list: (branch: string, q: string, tag: string | null) => ["contacts", branch, "list", q, tag] as const,
  meta: (branch: string) => ["contacts", branch, "meta"] as const,
  one: (branch: string, id: string) => ["contacts", branch, "one", id] as const,
  known: (branch: string) => ["contacts", branch, "known"] as const,
};

/** What to call somebody: their name, the one they gave themselves, or how to reach them. */
export const contactName = (c: {
  name: string | null;
  phone: string | null;
  email: string | null;
  channels?: { phone: string | null; username: string | null; profileName: string | null }[];
}): string => {
  const own = c.channels?.find((x) => x.profileName)?.profileName;
  const phone = c.phone ?? c.channels?.find((x) => x.phone)?.phone;
  const username = c.channels?.find((x) => x.username)?.username ?? null;
  return c.name ?? own ?? (phone ? showPhone(phone) : null) ?? c.email ?? showUsername(username) ?? "No name";
};

/** By name, a page at a time. `tag`: only those with it. */
export function useContacts(branch: string, q: string, tag: string | null, allowed: boolean) {
  return useInfiniteQuery({
    queryKey: keys.list(branch, q, tag),
    queryFn: ({ pageParam }) =>
      api<ContactPage>(`/contacts/query${query({ branch })}`, {
        method: "POST",
        json: {
          filter: { match: "all", rules: tag ? [{ field: "tags", op: "has_any", value: [tag] }] : [] },
          sort: { field: "name", dir: "asc" },
          q,
          page: pageParam.page,
          after: pageParam.after,
          pageSize: 50,
        },
      }),
    initialPageParam: { page: 1, after: undefined as string | undefined },
    getNextPageParam: (last, all) =>
      last.hasMore ? { page: all.length + 1, after: last.contacts.at(-1)?.id } : null,
    enabled: allowed && !!branch,
    placeholderData: keepPreviousData,
  });
}

/** The branch's fields and tags, and what this person may do. */
export function useContactsMeta(branch: string, allowed = true) {
  return useQuery({
    queryKey: keys.meta(branch),
    queryFn: () => api<ContactsMeta>(`/contacts/meta${query({ branch })}`),
    enabled: allowed && !!branch,
    staleTime: 60_000,
  });
}

export function useContact(branch: string, id: string | undefined) {
  return useQuery({
    queryKey: keys.one(branch, id ?? ""),
    queryFn: () => api<ContactDetail>(`/contacts/${id}${query({ branch })}`),
    enabled: !!branch && !!id,
  });
}

/** Their name is over their chats too. */
const changed = (qc: QueryClient, branch: string) =>
  Promise.all([
    qc.invalidateQueries({ queryKey: keys.branch(branch) }),
    qc.invalidateQueries({ queryKey: inbox.all }),
  ]);

export type ContactChange = {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  tagIds?: string[];
  attributes?: Record<string, unknown>;
  optOut?: { channelAccountId: string | null; optedOut: boolean };
};

/** Saves a contact, a new one without an id. Gives its id. */
export function useSaveContact(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, change }: { id?: string; change: ContactChange }) =>
      (
        await api<{ contact: { id: string } }>(`/contacts${id ? `/${id}` : ""}${query({ branch })}`, {
          method: id ? "PATCH" : "POST",
          json: change,
        })
      ).contact.id,
    onSuccess: () => changed(qc, branch),
  });
}

export function useDeleteContact(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/contacts/${id}${query({ branch })}`, { method: "DELETE" }),
    onSuccess: async (_, id) => {
      qc.removeQueries({ queryKey: keys.one(branch, id) });
      await changed(qc, branch);
    },
  });
}

/** Adds a note about somebody, or takes one away. */
export function useContactNotes(branch: string, id: string) {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: keys.one(branch, id) });
  const path = `/contacts/${id}/notes`;
  const add = useMutation({
    mutationFn: (body: string) => api(`${path}${query({ branch })}`, { method: "POST", json: { body } }),
    onSuccess,
  });
  const remove = useMutation({
    mutationFn: (note: string) => api(`${path}/${note}${query({ branch })}`, { method: "DELETE" }),
    onSuccess,
  });
  return { add, remove };
}

export function useAddTag(branch: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) =>
      (await api<{ tag: Tag }>("/tags", { method: "POST", json: { name, colour: "blue" } })).tag,
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.meta(branch) }),
  });
}

/** The branch's own WhatsApp number, to know which country its customers' short numbers are from. */
export function useBusinessPhone(branch: string) {
  return useQuery({
    queryKey: ["inbox", "channels"],
    queryFn: async () => (await api<{ channels: ChannelSummary[] }>("/channels")).channels,
    staleTime: 60_000,
    select: (all) => all.find((c) => c.branchId === branch && c.displayPhone)?.displayPhone ?? null,
  });
}

/* ------------------------------------------------------------------------------------------ import */

/**
 * The numbers and addresses Relay has in this branch, to mark them among the phone's contacts. Null when it
 * can't say: an answer too, or the screen would start over each time it's asked again.
 */
export function useKnown(branch: string) {
  return useQuery({
    queryKey: keys.known(branch),
    queryFn: () =>
      api<{ phones: string[]; emails: string[] }>(`/contacts/known${query({ branch })}`).then(
        (r): Known => ({ phones: new Set(r.phones), emails: new Set(r.emails) }),
        () => null,
      ),
    enabled: !!branch,
    staleTime: 0,
    gcTime: 0,
  });
}

type Import = {
  id: string;
  status: "reading" | "mapping" | "queued" | "running" | "done" | "failed";
  readError: string | null;
  sheets: { name: string }[] | null;
  total: number;
  processed: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: { row: number; reason: string }[];
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Adds people through the import the website uses for spreadsheets. It matches them by number with who is
 * already there, whoever wrote in first included, so nobody is there twice. `rename`: those get the phone's
 * names; otherwise they stay as they are. It goes on when the screen is left.
 */
export function useImportPeople(branch: string) {
  const qc = useQueryClient();
  const [part, setPart] = useState(0);
  const run = useMutation({
    mutationFn: async ({ people, rename }: { people: Person[]; rename: boolean }) => {
      setPart(0);
      const at = (path = "") => `/contacts/imports${path}${query({ branch })}`;
      const after = async (id: string, statuses: Import["status"][]) => {
        for (let lost = 0; ; await wait(600)) {
          try {
            const { import: now } = await api<{ import: Import }>(at(`/${id}`));
            lost = 0;
            if (now.total > 0) setPart(now.processed / now.total);
            if (!statuses.includes(now.status)) return now;
          } catch (err) {
            // A moment without a signal doesn't stop what Relay is doing.
            if (!(err instanceof Unreachable) || ++lost > 20) throw err;
          }
        }
      };
      const sent = await uploadSheet<{ import: Import }>(at(), "Phone contacts.csv", toSheet(people));
      const read = await after(sent.import.id, ["reading"]);
      const sheet = read.sheets?.[0]?.name;
      if (!sheet) throw new Error(read.readError ?? "unread");
      await api(at(`/${read.id}/start`), {
        method: "POST",
        json: {
          sheet,
          mapping: (["name", "phone", "email"] as const).map((kind, column) => ({
            column,
            header: kind,
            target: { kind },
          })),
          onMatch: rename ? "update" : "skip",
        },
      });
      const done = await after(read.id, ["queued", "running"]);
      if (done.status === "failed" && !done.processed) throw new Error("import failed");
      return done;
    },
    onSuccess: () => changed(qc, branch),
  });
  return { run, part };
}
