"use client";

import { answerPaths } from "@relay/core/agent-tools";
import { readAnswerPart, type WebhookTrigger } from "@relay/core/automations";
import { phoneCountries, readPhone, showPhone } from "@relay/core/phone";
import { SwitchRow } from "@relay/ui/components/choice";
import { Field } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Button } from "@relay/ui/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@relay/ui/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@relay/ui/ui/popover";
import { useEffect, useMemo, useState } from "react";
import { errorText } from "@/lib/api";
import { useWebhookLink, useWebhookSample } from "./queries";
import { SavedParts } from "./saved-parts";
import { LinkBox, ListenBox, type Listening, PathField } from "./webhook-parts";

/*
 * "A webhook arrives": the automation's own link to paste into another system, a test that shows what
 * that system really sends, and from it where the phone number is and which values to keep.
 */

type Change = (t: WebhookTrigger) => void;

export function WebhookTriggerForm({
  automationId,
  trigger: t,
  readOnly,
  onChange,
}: {
  automationId: string;
  trigger: WebhookTrigger;
  readOnly: boolean;
  onChange: Change;
}) {
  const link = useWebhookLink(automationId, !readOnly);
  const [since, setSince] = useState<Listening>(null);
  const sample = useWebhookSample(automationId, !readOnly, !!since);
  const last = sample.data ?? null;
  const suggested = link.data?.country ?? undefined;

  // The test arrived: stop listening, and fill in what can be guessed when nothing was chosen yet.
  const arrived = !!since && !!last && last.id !== since.last;
  useEffect(() => {
    if (!arrived || !last) return;
    setSince(null);
    if (t.phonePath) return;
    const country = t.country ?? suggested;
    const called = /phone|mobile|whats|tel|cell|msisdn/i;
    const phonePath =
      guess(last.data, called, (v) => !!readPhone(v, country)) ??
      // Written without its country code: the form then asks for the country.
      guess(last.data, called, (v) => /^\+?[\d\s().-]{7,}$/.test(String(v)));
    if (phonePath)
      onChange({
        ...t,
        phonePath,
        country,
        namePath: t.namePath ?? guess(last.data, /^(full|first|customer|contact|your)?[_ -]?name$/i),
      });
  }, [arrived, last, t, suggested, onChange]);

  if (readOnly)
    return (
      <p className="text-sm text-muted-foreground">
        Another system starts it by sending data to a private link. People who edit automations can see the
        link.
      </p>
    );
  if (link.isError) return <p className="text-sm text-destructive">{errorText(link.error)}</p>;
  if (!link.data) return <p className="text-sm text-muted-foreground">Making the link…</p>;

  const data = last?.data;
  const paths = data === undefined ? [] : answerPaths(data);
  return (
    <>
      <LinkBox
        automationId={automationId}
        link={link.data.webhook}
        label="Its private link"
        hint="Paste it where your other system asks for a webhook address. Anyone who has it can start this automation, so keep it out of your website's page code."
        example={{ name: "Asha Rao", phone: "+971501234567", order_id: "1001" }}
      />

      <ListenBox
        last={last}
        ready={!sample.isPending}
        since={since}
        onSince={setSince}
        pick={t.pick}
        onPick={(pick) => onChange({ ...t, pick })}
      />

      <PathField
        label="Phone number"
        hint={<PhoneCheck trigger={t} data={data} />}
        placeholder="customer.phone"
        value={t.phonePath}
        data={data}
        paths={paths}
        onChange={(phonePath) => onChange({ ...t, phonePath, country: t.country ?? suggested })}
      />
      <CountryField value={t.country} onChange={(country) => onChange({ ...t, country })} />
      <PathField
        optional
        label="Name"
        hint="For people who aren't contacts yet."
        placeholder="customer.name"
        value={t.namePath ?? ""}
        data={data}
        paths={paths}
        onChange={(v) => onChange({ ...t, namePath: v || undefined })}
      />
      <SavedParts
        label="Saved for later steps"
        empty="Nothing yet. Send a test and tick what you need, or add it by hand."
        pick={t.pick}
        onChange={(pick) => onChange({ ...t, pick })}
      />
      <SwitchRow
        label="Add new people as contacts"
        description="Off: it only runs for people who are already contacts."
        checked={t.addContacts !== false}
        onCheckedChange={(v) => onChange({ ...t, addContacts: v ? undefined : false })}
      />
      <p className="text-xs text-muted-foreground">
        Start with a template: WhatsApp only allows other messages in the 24 hours after someone writes to
        you. Only send people who agreed to hear from you.
      </p>
    </>
  );
}

/** The first value whose name looks right (and that passes the check). */
function guess(data: unknown, name: RegExp, fits: (v: string | number) => boolean = () => true) {
  return answerPaths(data).find((p) => {
    const v = readAnswerPart(data, p);
    return name.test(p.split(".").at(-1) ?? "") && v !== null && v !== "" && fits(v);
  });
}

/** Whom the example would message, so a wrong choice shows before it's live. */
function PhoneCheck({ trigger: t, data }: { trigger: WebhookTrigger; data: unknown }) {
  if (data === undefined || !t.phonePath) return <>Who it's for. Relay finds their chat by this number.</>;
  const raw = readAnswerPart(data, t.phonePath);
  const phone = readPhone(raw, t.country);
  if (phone) return <>In your test: {showPhone(phone)}</>;
  return (
    <span className="text-warning">
      {raw === null || raw === ""
        ? "This was empty in your test."
        : `“${String(raw).slice(0, 40)}” can't be read as a phone number${t.country ? "" : ". Choose the country below"}.`}
    </span>
  );
}

const always = "They always have one";

/** Searchable: there are about 240 countries. */
function CountryField({
  value,
  onChange,
}: {
  value?: string;
  onChange: (country: string | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const countries = useMemo(() => {
    const names = new Intl.DisplayNames(undefined, { type: "region" });
    return phoneCountries()
      .map((c) => ({ iso: c.iso, label: `${names.of(c.iso) ?? c.iso} (+${c.code})` }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, []);
  const pick = (iso: string | undefined) => {
    onChange(iso);
    setOpen(false);
  };
  const chosen = countries.find((c) => c.iso === value);
  return (
    <Field label="Numbers without a country code are from">
      {(control) => (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              {...control}
              type="button"
              variant="outline"
              className="w-full justify-between font-normal"
            >
              <span className="truncate">{chosen?.label ?? always}</span>
              <Icon name="chevronDown" className="text-muted-foreground" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-(--radix-popover-trigger-width) p-0">
            <Command>
              <CommandInput placeholder="Search a country or code" />
              <CommandList>
                <CommandEmpty>No country matches.</CommandEmpty>
                <CommandItem value={always} onSelect={() => pick(undefined)}>
                  {always}
                </CommandItem>
                {countries.map((c) => (
                  <CommandItem key={c.iso} value={`${c.label} ${c.iso}`} onSelect={() => pick(c.iso)}>
                    {c.label}
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      )}
    </Field>
  );
}
