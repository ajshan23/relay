"use client";

import { useConfirm } from "@relay/ui/components/confirm-dialog";
import { createDataTableColumns, DataTable } from "@relay/ui/components/data-table";
import { EmptyState } from "@relay/ui/components/empty-state";
import { FieldGroup, FormActions } from "@relay/ui/components/field";
import { Form, FormError, FormField, useZodForm } from "@relay/ui/components/form";
import { Icon, IconButton } from "@relay/ui/components/icon";
import { Modal } from "@relay/ui/components/modal";
import { Panel, Section } from "@relay/ui/components/section";
import { SelectField } from "@relay/ui/components/select-field";
import { Tag } from "@relay/ui/components/tag";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useMemo, useState } from "react";
import { z } from "zod";
import { type ApiKey, useApiKeyActions, useApiKeys } from "@/components/developers/queries";
import { useChannels } from "@/components/inbox/queries";
import { ApiError } from "@/lib/api";
import { errorText } from "./words";

/*
 * Settings → Developers: keys for Relay's Meta-compatible API. An app that already sends with WhatsApp's
 * Cloud API swaps the base URL and uses a key instead of a Meta token; the rest of its code stays.
 * Each key belongs to one WhatsApp number and is shown once.
 */

const col = createDataTableColumns<ApiKey>();
const when = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const whenTime = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify.success(`${what} copied`);
  } catch {
    notify.error("Couldn't copy. Your browser blocked it.");
  }
}

const schema = z.object({
  name: z.string().trim().min(1, "Give the key a name").max(80),
  channelAccountId: z.string().min(1, "Pick a WhatsApp number"),
});

export function DevelopersSettings() {
  const list = useApiKeys();
  const actions = useApiKeyActions();
  const [confirm, confirmElement] = useConfirm();
  const [open, setOpen] = useState(false);

  const columns = useMemo(
    () => [
      col.accessor("name", {
        header: "Key",
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium">{row.original.name}</span>
            <code className="text-xs text-muted-foreground">{row.original.prefix}…</code>
          </span>
        ),
      }),
      col.accessor("channelName", {
        header: "WhatsApp number",
        cell: ({ row }) => (
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{row.original.channelPhone ?? row.original.channelName}</span>
            <span className="truncate text-xs text-muted-foreground">
              Phone number ID {row.original.phoneNumberId}
            </span>
          </span>
        ),
      }),
      col.accessor("lastUsedAt", {
        header: "Last used",
        cell: ({ row }) =>
          row.original.revokedAt ? (
            <Tag size="sm" tone="danger">
              Revoked
            </Tag>
          ) : row.original.lastUsedAt ? (
            <span className="text-muted-foreground">
              {whenTime.format(new Date(row.original.lastUsedAt))}
            </span>
          ) : (
            <span className="text-muted-foreground">Never</span>
          ),
      }),
      col.accessor("createdAt", {
        header: "Created",
        cell: ({ row }) => (
          <span className="flex flex-col text-muted-foreground">
            <span>{when.format(new Date(row.original.createdAt))}</span>
            {row.original.createdBy ? <span className="text-xs">by {row.original.createdBy}</span> : null}
          </span>
        ),
      }),
      col.display({
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) =>
          row.original.revokedAt ? null : (
            <div className="flex justify-end">
              <IconButton
                icon="delete"
                size="sm"
                label={`Revoke ${row.original.name}`}
                onClick={async () => {
                  const ok = await confirm({
                    title: `Revoke ${row.original.name}?`,
                    description:
                      "Apps using this key stop sending at once. Messages already sent stay as they are. This can't be undone.",
                    confirmLabel: "Revoke key",
                    tone: "danger",
                  });
                  if (!ok) return;
                  actions.revoke.mutate(row.original.id, {
                    onSuccess: () => notify.success("Key revoked"),
                    onError: (err) => notify.error("Couldn't revoke it", { description: errorText(err) }),
                  });
                }}
              />
            </div>
          ),
      }),
    ],
    [actions.revoke, confirm],
  );

  const newButton = (
    <Button size="sm" onClick={() => setOpen(true)}>
      <Icon name="add" />
      New API key
    </Button>
  );

  if (list.isError && list.error instanceof ApiError && list.error.status === 403)
    return (
      <EmptyState
        icon={<Icon name="lock" />}
        title="Ask an admin for access"
        description="Managing API keys needs the Create and revoke API keys permission."
      />
    );

  const keys = list.data?.keys ?? [];
  const sample = keys.find((k) => !k.revokedAt);

  return (
    <div className="flex flex-col gap-10">
      {confirmElement}
      <Section
        title="API keys"
        description="Let your own apps send WhatsApp messages, like login codes, from your numbers. Each key works with one number."
        actions={newButton}
      >
        <DataTable
          aria-label="API keys"
          columns={columns}
          data={keys}
          loading={list.isPending}
          getRowId={(r) => r.id}
          empty={
            <EmptyState
              icon={<Icon name="key" />}
              title="No API keys yet"
              description="Make a key for the number your app should send from. Messages go out on your own WhatsApp account."
              action={newButton}
            />
          }
        />
      </Section>

      {list.data ? <HowToSend baseUrl={list.data.baseUrl} sample={sample} /> : null}

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="New API key"
        description="The key is shown once. Keep it on your server, never in an app people download."
      >
        <NewKeyForm onDone={() => setOpen(false)} />
      </Modal>
    </div>
  );
}

function NewKeyForm({ onDone }: { onDone: () => void }) {
  const actions = useApiKeyActions();
  const channels = useChannels();
  const numbers = (channels.data ?? []).filter((c) => c.type === "whatsapp");
  const [made, setMade] = useState<{ secret: string; name: string } | null>(null);
  const form = useZodForm(schema, {
    defaultValues: { name: "", channelAccountId: numbers.length === 1 ? (numbers[0]?.id ?? "") : "" },
  });

  if (made)
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm">
          Copy <span className="font-medium">{made.name}</span> now. For your safety Relay won't show it
          again; if you lose it, make a new one.
        </p>
        <div className="flex items-center gap-2">
          <TextInput
            readOnly
            value={made.secret}
            aria-label="API key"
            className="font-mono text-xs"
            onFocus={(e) => e.currentTarget.select()}
          />
          <Button type="button" variant="outline" onClick={() => copy(made.secret, "Key")}>
            <Icon name="copy" />
            Copy
          </Button>
        </div>
        <FormActions>
          <Button type="button" onClick={onDone}>
            I've copied it
          </Button>
        </FormActions>
      </div>
    );

  return (
    <Form
      form={form}
      onSubmit={async (v) => {
        try {
          const res = await actions.create.mutateAsync(v);
          setMade({ secret: res.secret, name: res.key.name });
        } catch (err) {
          throw new Error(errorText(err));
        }
      }}
    >
      <FieldGroup>
        <FormField
          control={form.control}
          name="name"
          label="Name"
          hint="Who uses it, e.g. Website login codes"
          required
        >
          {({ field, control }) => (
            <TextInput
              {...field}
              {...control}
              placeholder="Website login codes"
              autoComplete="off"
              autoFocus
            />
          )}
        </FormField>
        <FormField control={form.control} name="channelAccountId" label="WhatsApp number" required>
          {({ field, control }) => (
            <SelectField
              {...control}
              ref={field.ref}
              value={field.value}
              onValueChange={field.onChange}
              onBlur={field.onBlur}
              placeholder={numbers.length ? "Pick a number" : "No WhatsApp numbers connected"}
              options={numbers.map((n) => ({
                value: n.id,
                label: n.displayPhone ? `${n.displayName} · ${n.displayPhone}` : n.displayName,
              }))}
            />
          )}
        </FormField>
        <FormError />
        <FormActions>
          <Button type="button" variant="outline" onClick={onDone}>
            Cancel
          </Button>
          <Button type="submit">Make key</Button>
        </FormActions>
      </FieldGroup>
    </Form>
  );
}

/** The two changes an app makes, and a ready-to-run example. */
function HowToSend({ baseUrl, sample }: { baseUrl: string; sample: ApiKey | undefined }) {
  const phoneId = sample?.phoneNumberId ?? "{phone-number-id}";
  const example = `curl -X POST "${baseUrl}/v23.0/${phoneId}/messages" \\
  -H "Authorization: Bearer rly_live_…" \\
  -H "Content-Type: application/json" \\
  -d '{
    "messaging_product": "whatsapp",
    "to": "971501234567",
    "type": "template",
    "template": {
      "name": "login_code",
      "language": { "code": "en" },
      "components": [
        { "type": "body", "parameters": [{ "type": "text", "text": "482913" }] },
        { "type": "button", "sub_type": "url", "index": "0",
          "parameters": [{ "type": "text", "text": "482913" }] }
      ]
    }
  }'`;
  return (
    <Section
      title="How to send"
      description="Already using WhatsApp's Cloud API? Change the address and the token. Paths, bodies, answers and errors stay Meta's."
    >
      <Panel className="flex flex-col gap-5">
        <dl className="grid gap-4 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-muted-foreground">Address</dt>
          <dd className="flex min-w-0 flex-col gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <code className="truncate rounded bg-muted px-1.5 py-0.5 text-xs">{baseUrl}</code>
              <IconButton
                icon="copy"
                size="sm"
                label="Copy the address"
                onClick={() => copy(baseUrl, "Address")}
              />
            </span>
            <span className="text-xs text-muted-foreground">
              In place of <code>https://graph.facebook.com</code>. Keep the version (v23.0 or yours).
            </span>
          </dd>
          <dt className="text-muted-foreground">Token</dt>
          <dd className="text-muted-foreground">
            Your Relay key, in <code className="text-foreground">Authorization: Bearer …</code>
          </dd>
          <dt className="text-muted-foreground">What works</dt>
          <dd className="flex flex-col gap-1 text-muted-foreground">
            <code className="text-xs text-foreground">POST /{"{phone-number-id}"}/messages</code>
            <code className="text-xs text-foreground">POST /{"{phone-number-id}"}/media</code>
            <code className="text-xs text-foreground">GET /{"{waba-id}"}/message_templates</code>
          </dd>
          <dt className="text-muted-foreground">Billing</dt>
          <dd className="text-muted-foreground">
            Messages go out on your own WhatsApp account, so Meta charges it as usual.
          </dd>
          <dt className="text-muted-foreground">In the inbox</dt>
          <dd className="text-muted-foreground">
            Each message shows in that customer's chat as sent by the API. Login codes are hidden, and new
            chats start closed until the customer replies.
          </dd>
        </dl>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Example: send a login code</span>
            <Button type="button" size="sm" variant="ghost" onClick={() => copy(example, "Example")}>
              <Icon name="copy" size="sm" />
              Copy
            </Button>
          </div>
          <pre className="scroll-thin overflow-x-auto rounded-md bg-muted p-3 text-xs leading-relaxed">
            <code>{example}</code>
          </pre>
        </div>
      </Panel>
    </Section>
  );
}
