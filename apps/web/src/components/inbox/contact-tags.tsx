"use client";

import { Icon } from "@relay/ui/components/icon";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@relay/ui/ui/popover";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { TagChips } from "@/components/contacts/cells";
import { useContactActions, useContactsMeta } from "@/components/contacts/queries";
import { TagPicker } from "@/components/contacts/tag-picker";
import { ApiError } from "@/lib/api";
import { keys } from "./queries";
import type { ConversationDetail } from "./types";

/*
 * Tag the customer without leaving the chat: the same tags and picker as Contacts. Shown only to people
 * who may see this branch's contacts; editing needs "Edit contacts".
 */

type Contact = NonNullable<ConversationDetail["contact"]>;

function useSaveTags(conversationId: string, contact: Contact) {
  const qc = useQueryClient();
  const actions = useContactActions();
  return (tagIds: string[]) =>
    actions.update.mutate(
      { id: contact.id, patch: { tagIds } },
      {
        onSettled: () => qc.invalidateQueries({ queryKey: keys.detail(conversationId) }),
        onError: (err) =>
          notify.error("Tags not saved", {
            description: err instanceof ApiError ? err.message : "Check your connection and try again.",
          }),
      },
    );
}

/** The tag button in the conversation header: tick tags on or off for this customer. */
export function TagButton({ conversationId, contact }: { conversationId: string; contact: Contact }) {
  const meta = useContactsMeta();
  const save = useSaveTags(conversationId, contact);
  const [open, setOpen] = useState(false);
  if (!meta.data?.canEdit) return null;
  const n = contact.tagIds.length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5 px-2"
          aria-label={n ? `Tags (${n})` : "Add tags"}
          title="Tag this customer"
        >
          <Icon name="tag" />
          {n ? <span className="text-xs tabular-nums">{n}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-2">
        <TagPicker tags={meta.data.tags} value={contact.tagIds} onChange={save} />
      </PopoverContent>
    </Popover>
  );
}

/** The customer's tags in the details panel, editable in place. */
export function TagsRow({ conversationId, contact }: { conversationId: string; contact: Contact }) {
  const meta = useContactsMeta();
  const save = useSaveTags(conversationId, contact);
  const [open, setOpen] = useState(false);
  if (!meta.data) return null;
  const chips = <TagChips ids={contact.tagIds} tags={meta.data.tags} />;
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-sm font-semibold">Tags</p>
      {meta.data.canEdit ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="Edit tags"
              className="-mx-1.5 flex min-h-8 items-center rounded-md px-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {contact.tagIds.length ? chips : <span className="text-muted-foreground">Add tags</span>}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-2">
            <TagPicker tags={meta.data.tags} value={contact.tagIds} onChange={save} />
          </PopoverContent>
        </Popover>
      ) : (
        <div className="text-sm">{chips}</div>
      )}
    </div>
  );
}
