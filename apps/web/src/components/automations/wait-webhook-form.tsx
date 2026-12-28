"use client";

import { answerPaths } from "@relay/core/agent-tools";
import { type AutomationDefinition, readAnswerPart, type WaitWebhookConfig } from "@relay/core/automations";
import { Segmented } from "@relay/ui/components/choice";
import { Field } from "@relay/ui/components/field";
import { SelectField } from "@relay/ui/components/select-field";
import { TextInput } from "@relay/ui/components/text-input";
import { useEffect, useState } from "react";
import { errorText } from "@/lib/api";
import { type EditorOptions, useWebhookLink, useWebhookSample } from "./queries";
import { cleanName, SavedParts } from "./saved-parts";
import { InputWithVariables } from "./text-with-variables";
import { CopyField, LinkBox, ListenBox, type Listening, PathField } from "./webhook-parts";
import { minutesLabel } from "./words";

/*
 * "Wait for a webhook": what it's called, how Relay knows which customer an answer is for, how long to
 * wait, and (from a real test) which values to keep.
 */

const times = [15, 60, 180, 720, 1440, 2880, 4320, 10_080, 20_160, 43_200];

export function WaitWebhookForm({
  automationId,
  config,
  set,
  def,
  options,
  readOnly,
}: {
  automationId: string;
  config: Record<string, unknown>;
  set: (patch: Partial<WaitWebhookConfig>) => void;
  def: AutomationDefinition;
  options?: EditorOptions;
  readOnly: boolean;
}) {
  const c = {
    by: "link",
    matchPath: "",
    matchValue: "",
    timeoutMinutes: 1440,
    pick: [],
    ...config,
  } as unknown as WaitWebhookConfig;
  const name = c.saveAs ?? "";
  const link = useWebhookLink(automationId, !readOnly);
  const [since, setSince] = useState<Listening>(null);
  const sample = useWebhookSample(automationId, !readOnly && !!name, !!since, name);
  const last = sample.data ?? null;
  const arrived = !!since && !!last && last.id !== since.last;
  useEffect(() => {
    if (arrived) setSince(null);
  }, [arrived]);

  const data = last?.data;
  const url = link.data && name ? `${link.data.webhook.url}/${name}` : "";
  const minutes = times.includes(c.timeoutMinutes)
    ? times
    : [...times, c.timeoutMinutes].sort((a, b) => a - b);
  return (
    <>
      <Field
        label="What you're waiting for"
        hint={
          <>
            A short name, like payment. Later steps use{" "}
            <code className="font-mono break-all">{`{{values.${name || "name"}.…}}`}</code>
          </>
        }
      >
        <TextInput
          value={name}
          maxLength={40}
          onChange={(e) => {
            setSince(null);
            set({ saveAs: cleanName(e.target.value) });
          }}
        />
      </Field>
      <Field label="Wait up to" hint="Then it takes “Nothing came”.">
        <SelectField
          value={String(c.timeoutMinutes)}
          onValueChange={(v) => set({ timeoutMinutes: Number(v) })}
          options={minutes.map((m) => ({ value: String(m), label: minutesLabel(m) }))}
        />
      </Field>
      <Field
        label="How Relay knows which customer it's for"
        hint={
          c.by === "link"
            ? "Best when your system lets you give it an address with each order or payment."
            : "For a system that has one webhook address for everything."
        }
      >
        <Segmented
          aria-label="How Relay knows which customer it's for"
          value={c.by}
          onChange={(by) => set({ by })}
          options={[
            { value: "link", label: "A link for each" },
            { value: "match", label: "A value in it" },
          ]}
        />
      </Field>

      {readOnly ? null : link.isError ? (
        <p className="text-sm text-destructive">{errorText(link.error)}</p>
      ) : !link.data ? (
        <p className="text-sm text-muted-foreground">Making the link…</p>
      ) : !name ? (
        <p className="text-sm text-muted-foreground">Give it a name first.</p>
      ) : c.by === "link" ? (
        <Field
          label="Each customer's own link"
          hint="Put this in the “Call an API” step before this one, where your system asks for a callback or webhook address. Relay fills in a different link for every customer."
        >
          <CopyField value={`{{callback.${name}}}`} what="Detail" />
        </Field>
      ) : (
        <LinkBox
          automationId={automationId}
          link={{ ...link.data.webhook, url }}
          label="Address for your system"
          hint="Paste it where your system asks for a webhook address. It ends with the name above, so paste it again if you change the name."
          example={{ order_id: "1001", status: "paid" }}
        />
      )}

      {readOnly || !link.data || !name ? null : (
        <ListenBox
          last={last}
          ready={!sample.isPending}
          since={since}
          onSince={setSince}
          pick={c.pick}
          onPick={(pick) => set({ pick })}
        >
          {c.by === "link" ? (
            <Field
              label="Test address"
              hint="Only for trying it out. “Run test” in your “Call an API” step uses it by itself."
            >
              <CopyField value={url} what="Test address" />
            </Field>
          ) : null}
        </ListenBox>
      )}

      {c.by === "match" ? (
        <>
          <PathField
            label="The value that says who it's for"
            hint="Something your system sends back, like the order number."
            placeholder="order.id"
            value={c.matchPath}
            data={data}
            paths={data === undefined ? [] : answerPaths(data)}
            onChange={(matchPath) => set({ matchPath })}
          />
          <Field label="It has to equal" hint={<MatchHint config={c} data={data} />}>
            {(control) => (
              <InputWithVariables
                control={control}
                value={c.matchValue}
                onChange={(matchValue) => set({ matchValue })}
                def={def}
                options={options}
                placeholder="{{values.order.id}}"
              />
            )}
          </Field>
        </>
      ) : null}

      <SavedParts
        label="Saved for later steps"
        empty="Nothing yet. Send a test and tick what you need, or add it by hand."
        pick={c.pick}
        onChange={(pick) => set({ pick })}
      />
      <p className="text-xs text-muted-foreground">
        An answer that comes before this step counts too. If a day or more can pass, carry on with a template:
        WhatsApp only allows other messages in the 24 hours after they last wrote.
      </p>
    </>
  );
}

function MatchHint({ config: c, data }: { config: WaitWebhookConfig; data: unknown }) {
  const got = data === undefined || !c.matchPath ? null : readAnswerPart(data, c.matchPath);
  if (got === null || got === "") return <>A detail Relay already has for this customer.</>;
  return <>In your test it was “{String(got).slice(0, 60)}”.</>;
}
