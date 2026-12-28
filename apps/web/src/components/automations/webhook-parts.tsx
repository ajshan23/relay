"use client";

import { answerPaths } from "@relay/core/agent-tools";
import { readAnswerPart } from "@relay/core/automations";
import { useConfirm } from "@relay/ui/components/confirm-dialog";
import { Field, FieldGroup } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { SelectField } from "@relay/ui/components/select-field";
import { Tag } from "@relay/ui/components/tag";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useState } from "react";
import { errorText } from "@/lib/api";
import { useWebhookActions, type WebhookLink, type WebhookSample } from "./queries";
import { type SavedPart, TickParts } from "./saved-parts";
import { when } from "./words";

/*
 * What "A webhook arrives" and "Wait for a webhook" share: the address to give another system, listening
 * for a test, and choosing where a value is in what it sent.
 */

export async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify.success(`${what} copied`);
  } catch {
    notify.error("Couldn't copy. Your browser blocked it.");
  }
}

/** Set while someone listens: the newest request there was when they started. */
export type Listening = { last: string | null } | null;

/** "Send a test": listen, then tick what later steps need in what really arrived. */
export function ListenBox({
  last,
  ready,
  since,
  onSince,
  pick,
  onPick,
  children,
}: {
  last: WebhookSample | null;
  ready: boolean;
  since: Listening;
  onSince: (s: Listening) => void;
  pick: SavedPart[];
  onPick: (pick: SavedPart[]) => void;
  /** Where to send the test, when it isn't said elsewhere. */
  children?: React.ReactNode;
}) {
  const data = last?.data;
  const paths = data === undefined ? [] : answerPaths(data);
  return (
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
      {children}
      {since ? (
        <div className="flex items-center gap-2" role="status">
          <Tag size="sm" tone="primary">
            Listening…
          </Tag>
          <Button type="button" size="sm" variant="ghost" onClick={() => onSince(null)}>
            Stop
          </Button>
        </div>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={!ready}
          onClick={() => onSince({ last: last?.id ?? null })}
        >
          <Icon name="play" size="sm" /> {last ? "Listen again" : "Listen for a test"}
        </Button>
      )}
      {paths.length && !since ? <TickParts data={data} paths={paths} pick={pick} onChange={onPick} /> : null}
    </div>
  );
}

/** An address or a {{detail}} to copy. */
export function CopyField({ value, what }: { value: string; what: string }) {
  return (
    <TextInput
      readOnly
      aria-label={what}
      className="font-mono text-[13px]"
      value={value}
      onFocus={(e) => e.target.select()}
      trailing={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Copy ${what.toLowerCase()}`}
          title={`Copy ${what.toLowerCase()}`}
          onClick={() => void copy(value, what)}
        >
          <Icon name="copy" />
        </Button>
      }
    />
  );
}

const BY_HAND = "__by_hand__";
const NONE = "__none__";

/** Where a value is: picked from the test, or typed when there's none yet. */
export function PathField({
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

// ---------------------------------------------------------------- the link

export function LinkBox({
  automationId,
  link,
  label,
  hint,
  example: body,
}: {
  automationId: string;
  link: WebhookLink;
  label: string;
  hint: string;
  /** What an example request carries. */
  example: Record<string, unknown>;
}) {
  const { replace, setHeader } = useWebhookActions(automationId);
  const [confirm, confirmElement] = useConfirm();
  const [editing, setEditing] = useState(false);
  const example = [
    `curl -X POST '${link.url}' \\`,
    "  -H 'Content-Type: application/json' \\",
    ...(link.header ? [`  -H '${link.header}: YOUR-SECRET' \\`] : []),
    `  -d '${JSON.stringify(body)}'`,
  ].join("\n");

  async function onReplace() {
    const ok = await confirm({
      title: "Make a new link?",
      description:
        "The old link stops working at once, for everything this automation uses it for. You'll have to paste the new one into your other system.",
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
      description: "Then the link alone is enough to send data to this automation.",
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
      <Field label={label} hint={hint}>
        <CopyField value={link.url} what="Link" />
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
