"use client";

import { formatMoney, toMinor } from "@relay/core/catalog";
import { type BusinessFacts, type FactService, hoursInShort, priceSaysMore } from "@relay/core/learn";
import { Icon, type IconName } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { Panel, Section } from "@relay/ui/components/section";
import { TextArea } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Checkbox } from "@relay/ui/ui/checkbox";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { useState } from "react";
import { errorText } from "@/components/agents/agents-page";
import { useKnowledge, useKnowledgeActions } from "@/components/agents/queries";
import { type Start, useStartActions } from "./queries";

/** What Mira learned: the business in short, its prices (to add to the catalogue), and a way to correct it. */

export function Learned({ start, facts }: { start: Start; facts: BusinessFacts }) {
  const [correcting, setCorrecting] = useState(false);
  const rows: [IconName, string, string | null][] = [
    ["clock", "Open", facts.hours.length ? hoursInShort(facts.hours) : facts.hoursText],
    ["location", "Address", facts.address],
    ["phone", "Phone", facts.phone],
  ];
  return (
    <Section
      title="What Mira learned"
      actions={
        start.canManage && start.factsSourceId ? (
          <Button size="sm" variant="ghost" onClick={() => setCorrecting(true)}>
            <Icon name="edit" size="sm" />
            Correct it
          </Button>
        ) : null
      }
    >
      <Panel className="flex flex-col gap-3 text-sm">
        {start.factsEdited ? (
          <p className="whitespace-pre-wrap">{start.factsEdited}</p>
        ) : (
          <>
            {facts.summary ? <p>{facts.summary}</p> : null}
            {rows.some(([, , v]) => v) ? (
              <dl className="flex flex-col gap-2 border-t pt-3">
                {rows.map(([icon, label, value]) =>
                  value ? (
                    <div key={label} className="flex items-start gap-2.5">
                      <Icon name={icon} size="sm" className="mt-0.5 text-muted-foreground" />
                      <dt className="sr-only">{label}</dt>
                      <dd className="min-w-0 flex-1 wrap-break-word">{value}</dd>
                    </div>
                  ) : null,
                )}
              </dl>
            ) : null}
          </>
        )}
      </Panel>
      {facts.services === null ? (
        <Panel className="flex flex-col gap-2.5" aria-busy>
          <p className="text-[13px] text-muted-foreground">Writing down your prices…</p>
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/3" />
        </Panel>
      ) : facts.services.length ? (
        <Services services={facts.services} canAdd={start.canCatalogue} />
      ) : null}
      {correcting && start.factsSourceId ? (
        <Correct sourceId={start.factsSourceId} onClose={() => setCorrecting(false)} />
      ) : null}
    </Section>
  );
}

function priceOf(s: FactService) {
  // One exact price reads better in our own format; "a month" and anything looser keeps the business's words.
  if (s.price !== null && !priceSaysMore(s.priceText))
    return s.currency ? formatMoney(toMinor(s.price, s.currency), s.currency) : s.price.toLocaleString();
  return s.priceText ?? "No price";
}

function Services({ services, canAdd }: { services: FactService[]; canAdd: boolean }) {
  const { addServices } = useStartActions();
  const open = services.filter((s) => !s.itemId);
  // Everything with a price is ticked; people untick what they don't want.
  const [off, setOff] = useState<Set<string>>(
    () => new Set(services.filter((s) => s.price === null && !s.priceText).map((s) => s.name)),
  );
  const added = services.length - open.length;
  const picked = open.filter((s) => !off.has(s.name));
  const toggle = (name: string, on: boolean) =>
    setOff((cur) => {
      const next = new Set(cur);
      if (on) next.delete(name);
      else next.add(name);
      return next;
    });
  const priced = services.filter((s) => s.priceText || s.price !== null).length;
  return (
    <Panel padding="none">
      <div className="flex items-center gap-3 border-b px-4 py-2.5">
        <p className="min-w-0 flex-1 text-sm font-medium">
          {priced
            ? `${priced} ${priced === 1 ? "price" : "prices"} found`
            : `${services.length} things you offer`}
        </p>
        {!canAdd ? null : picked.length || !added ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!picked.length || addServices.isPending}
            onClick={() =>
              addServices.mutate(
                picked.map((s) => s.name),
                {
                  onSuccess: ({ added }) =>
                    notify.success(`${added} added to your catalogue`, {
                      description: "Mira can now show them as cards. Add photos in AI agent → Items.",
                    }),
                  onError: (err) => notify.error("Not added", { description: errorText(err) }),
                },
              )
            }
          >
            {addServices.isPending ? "Adding…" : `Add ${picked.length} to catalogue`}
          </Button>
        ) : (
          <span className="flex items-center gap-1.5 text-[13px] text-good">
            <Icon name="success" size="sm" />
            {added} in your catalogue
          </span>
        )}
      </div>
      <ul className="max-h-72 divide-y overflow-y-auto">
        {services.map((s) => {
          const id = `service-${s.name}`;
          return (
            <li key={s.name} className="flex items-center gap-3 px-4 py-2 text-sm">
              {s.itemId ? (
                <Icon name="check" size="sm" className="text-good" aria-label="In your catalogue" />
              ) : canAdd ? (
                <Checkbox
                  id={id}
                  checked={!off.has(s.name)}
                  onCheckedChange={(v) => toggle(s.name, v === true)}
                />
              ) : null}
              <label htmlFor={id} className="min-w-0 flex-1 wrap-break-word">
                {s.name}
              </label>
              <span className="max-w-[45%] shrink-0 text-right text-[13px] text-muted-foreground tabular-nums">
                {priceOf(s)}
              </span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

function Correct({ sourceId, onClose }: { sourceId: string; onClose: () => void }) {
  const note = useKnowledge().data?.find((s) => s.id === sourceId);
  const { edit } = useKnowledgeActions();
  const { refresh } = useStartActions();
  const [text, setText] = useState<string | null>(null);
  const value = text ?? note?.body ?? "";
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Correct what Mira learned"
      description="She answers from this note. If your website says something else, change it there too, or she may find both."
      footer={
        <ModalActions>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!note || !value.trim() || edit.isPending || text === null}
            onClick={() =>
              edit.mutate(
                { id: sourceId, body: value.trim() },
                {
                  onSuccess: () => {
                    void refresh();
                    notify.success("Saved", { description: "Mira uses it from now on." });
                    onClose();
                  },
                  onError: (err) => notify.error("Not saved", { description: errorText(err) }),
                },
              )
            }
          >
            {edit.isPending ? "Saving…" : "Save"}
          </Button>
        </ModalActions>
      }
    >
      <div className="px-6 pb-5">
        {note ? (
          <TextArea
            aria-label="Business facts"
            minRows={10}
            maxRows={20}
            maxLength={50_000}
            value={value}
            onChange={(e) => setText(e.target.value)}
          />
        ) : (
          <Skeleton className="h-60 w-full" />
        )}
      </div>
    </Modal>
  );
}
