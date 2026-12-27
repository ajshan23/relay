"use client";

import { answerPaths } from "@relay/core/agent-tools";
import { readAnswerPart, type WebhookTrigger } from "@relay/core/automations";
import { phoneCountries, readPhone, showPhone } from "@relay/core/phone";
import { SwitchRow } from "@relay/ui/components/choice";
import { useConfirm } from "@relay/ui/components/confirm-dialog";
import { Field, FieldGroup } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { SelectField } from "@relay/ui/components/select-field";
import { Tag } from "@relay/ui/components/tag";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@relay/ui/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@relay/ui/ui/popover";
import { useEffect, useMemo, useState } from "react";
import { errorText } from "@/lib/api";
import { useWebhookActions, useWebhookLink, useWebhookSample, type WebhookLink } from "./queries";
import { SavedParts, TickParts } from "./saved-parts";
import { when } from "./words";

/*
 * "A webhook arrives": the automation's own link to paste into another system, a test that shows what
 * that system really sends, and from it where the phone number is and which values to keep.
 */

type Change = (t: WebhookTrigger) => void;

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify.success(`${what} copied`);
  } catch {
    notify.error("Couldn't copy. Your browser blocked it.");
  }
}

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
  const [since, setSince] = useState<{ last: string | null } | null>(null);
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
      <LinkBox automationId={automationId} link={link.data.webhook} />

      <div className="flex flex-col gap-3 rounded-lg border p-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">Send a test</span>
          <span className="text-[13px] text-muted-foreground">
            {since
              ? "Now send one from your other system. What it sends shows up here by itself."
              : last
                ? `The last one arrived ${when(last.receivedAt)}.`
                : "So Relay knows what your system sends. Press the button, then send one from there."}
          </span>
        </div>
        {since ? (
          <div className="flex items-center gap-2" role="status">
            <Tag size="sm" tone="primary">
              Listening…
            </Tag>
            <Button type="button" size="sm" variant="ghost" onClick={() => setSince(null)}>
              Stop
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="self-start"
            disabled={sample.isPending}
            onClick={() => setSince({ last: last?.id ?? null })}
          >
            <Icon name="play" size="sm" /> {last ? "Listen again" : "Listen for a test"}
          </Button>
        )}
        {paths.length && !since ? (
          <TickParts data={data} paths={paths} pick={t.pick} onChange={(pick) => onChange({ ...t, pick })} />
        ) : null}
      </div>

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

const BY_HAND = "__by_hand__";
const NONE = "__none__";

/** Where a value is: picked from the test, or typed when there's none yet. */
function PathField({
  label,
  hint,
  optional,
  placeholder,
  value,
  data,
  paths,
  onChange,
}: {
  label: string;
  hint: React.ReactNode;
  optional?: boolean;
  placeholder: string;
  value: string;
  data: unknown;
  paths: string[];
  onChange: (path: string) => void;
}) {
  const [typing, setTyping] = useState(false);
  if (typing || !paths.length)
    return (
      <Field label={label} hint={hint} optional={optional}>
        <TextInput
          autoFocus={typing}
          className="font-mono text-[13px]"
          placeholder={placeholder}
          maxLength={300}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </Field>
    );
  const known = !value || paths.includes(value) ? paths : [value, ...paths];
  return (
    <Field label={label} hint={hint} optional={optional}>
      <SelectField
        placeholder="Pick it from your test"
        value={value || (optional ? NONE : undefined)}
        onValueChange={(v) => (v === BY_HAND ? setTyping(true) : onChange(v === NONE ? "" : v))}
        options={[
          ...(optional ? [{ value: NONE, label: "None" }] : []),
          ...known.map((p) => ({
            value: p,
            label: <span className="font-mono text-[13px]">{p}</span>,
            description: (
              <span className="line-clamp-1 break-all">{String(readAnswerPart(data, p) ?? "empty")}</span>
            ),
          })),
          { value: BY_HAND, label: "Type it by hand…" },
        ]}
      />
    </Field>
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

// ---------------------------------------------------------------- the link

function LinkBox({ automationId, link }: { automationId: string; link: WebhookLink }) {
  const { replace, setHeader } = useWebhookActions(automationId);
  const [confirm, confirmElement] = useConfirm();
  const [editing, setEditing] = useState(false);
  const example = [
    `curl -X POST '${link.url}' \\`,
    "  -H 'Content-Type: application/json' \\",
    ...(link.header ? [`  -H '${link.header}: YOUR-SECRET' \\`] : []),
    `  -d '{"name":"Asha Rao","phone":"+971501234567","order_id":"1001"}'`,
  ].join("\n");

  async function onReplace() {
    const ok = await confirm({
      title: "Make a new link?",
      description:
        "The old link stops working at once. You'll have to paste the new one into your other system.",
      confirmLabel: "Make a new link",
      tone: "danger",
    });
    if (ok)
      replace.mutate(undefined, {
        onSuccess: () => notify.success("New link made. Copy it into your other system."),
        onError: (err) => notify.error("Not changed", { description: errorText(err) }),
      });
  }
  async function onNoHeader() {
    const ok = await confirm({
      title: "Stop checking the header?",
      description: "Then anyone who has the link can start this automation.",
      confirmLabel: "Stop checking",
      tone: "danger",
    });
    if (ok)
      setHeader.mutate(null, {
        onSuccess: () => notify.success("The header isn't checked any more"),
        onError: (err) => notify.error("Not changed", { description: errorText(err) }),
      });
  }

  return (
    <div className="flex flex-col gap-1.5">
      <Field
        label="Its private link"
        hint="Paste it where your other system asks for a webhook address. Anyone who has it can start this automation, so keep it out of your website's page code."
      >
        <TextInput
          readOnly
          className="font-mono text-[13px]"
          value={link.url}
          onFocus={(e) => e.target.select()}
          trailing={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Copy the link"
              title="Copy the link"
              onClick={() => void copy(link.url, "Link")}
            >
              <Icon name="copy" />
            </Button>
          }
        />
      </Field>
      <div className="-ml-2 flex flex-wrap gap-1">
        <Button type="button" size="xs" variant="ghost" onClick={() => void copy(example, "Example")}>
          Copy an example request
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => (link.header ? void onNoHeader() : setEditing(true))}
        >
          {link.header ? `Stop checking ${link.header}` : "Also check a secret header"}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="text-muted-foreground"
          disabled={replace.isPending}
          onClick={() => void onReplace()}
        >
          Make a new link
        </Button>
      </div>
      {editing ? (
        <HeaderModal
          busy={setHeader.isPending}
          onClose={() => setEditing(false)}
          onSave={(header) =>
            setHeader.mutate(header, {
              onSuccess: () => {
                notify.success("Saved. Requests without this header are refused now.");
                setEditing(false);
              },
              onError: (err) => notify.error("Not saved", { description: errorText(err) }),
            })
          }
        />
      ) : null}
      {confirmElement}
    </div>
  );
}

function HeaderModal({
  busy,
  onClose,
  onSave,
}: {
  busy: boolean;
  onClose: () => void;
  onSave: (header: { name: string; value: string }) => void;
}) {
  const [name, setName] = useState("X-Relay-Key");
  const [value, setValue] = useState(() =>
    [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join(""),
  );
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      size="sm"
      title="Check a secret header"
      description="Requests without it are refused, even with the right link. Set the same header in your other system."
      footer={
        <ModalActions>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={busy || !name.trim() || !value.trim()}
            onClick={() => onSave({ name: name.trim(), value: value.trim() })}
          >
            {busy ? "Saving…" : "Save"}
          </Button>
        </ModalActions>
      }
    >
      <FieldGroup className="px-6 pb-5">
        <Field label="Header">
          <TextInput
            className="font-mono text-[13px]"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="Secret" hint="Copy it now: it isn't shown again.">
          <TextInput
            className="font-mono text-[13px]"
            autoComplete="off"
            value={value}
            maxLength={500}
            onChange={(e) => setValue(e.target.value)}
            trailing={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Copy the secret"
                onClick={() => void copy(value, "Secret")}
              >
                <Icon name="copy" />
              </Button>
            }
          />
        </Field>
      </FieldGroup>
    </Modal>
  );
}
