"use client";

import {
  type Ask,
  type WebchatMessage,
  type WebchatPatch,
  type WebchatSeen,
  type WebchatSettings,
  webchatLimits,
  webchatSettings,
} from "@relay/core/webchat";
import { Segmented } from "@relay/ui/components/choice";
import { EmptyState } from "@relay/ui/components/empty-state";
import { Field, FieldGroup } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { Panel, Section } from "@relay/ui/components/section";
import { SelectField } from "@relay/ui/components/select-field";
import { Tag } from "@relay/ui/components/tag";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { cn } from "@relay/ui/lib/utils";
import { Button } from "@relay/ui/ui/button";
import { Skeleton } from "@relay/ui/ui/skeleton";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { listTime } from "@/components/inbox/format";
import { keys, useChannels } from "@/components/inbox/queries";
import type { ChannelSummary } from "@/components/inbox/types";
import { useBranch } from "@/components/shell/branch-context";
import { ChatWindow } from "@/components/webchat/chat-window";
import { ApiError, api, errorText } from "@/lib/api";
import { useMe } from "@/lib/me";

/**
 * Website chats in Settings → Channels: adding one, the code that goes on the website, and how the chat
 * looks, with the visitor's own window as the preview.
 */

type Meta = Partial<WebchatSettings> & WebchatSeen;
const metaOf = (ch: ChannelSummary) => (ch.providerMeta ?? {}) as Meta;

/** One line under a website chat in the list. */
export function websiteFacts(ch: ChannelSummary): string[] {
  const { seenAt } = metaOf(ch);
  return [seenAt ? `Last seen on your website ${listTime(seenAt)}` : "Not seen on your website yet"];
}

const fieldOf = (err: unknown) =>
  err instanceof ApiError ? ((err.body as { field?: string } | undefined)?.field ?? null) : null;

export function AddWebsiteChatDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { branch } = useBranch();
  const { me } = useMe();
  const router = useRouter();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [site, setSite] = useState("");
  const [error, setError] = useState<{ field: string | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const business = me.organization?.name ?? branch.name;

  useEffect(() => {
    if (!open) return;
    setName(business);
    setSite("");
    setError(null);
  }, [open, business]);

  const create = async () => {
    if (busy) return;
    if (!site.trim()) return setError({ field: "sites", text: "Add the website the chat goes on." });
    setBusy(true);
    setError(null);
    try {
      const { channel } = await api<{ channel: ChannelSummary }>(
        `/channels/website?branch=${encodeURIComponent(branch.id)}`,
        { method: "POST", json: { name, sites: [site] } satisfies WebchatPatch },
      );
      await qc.invalidateQueries({ queryKey: keys.channels() });
      onOpenChange(false);
      router.push(`/settings/channels/website/${channel.id}`);
    } catch (err) {
      setError({ field: fieldOf(err), text: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Add a website chat"
      description={`A chat button for your website. Messages arrive in ${branch.name}'s inbox, and your AI agent can answer them.`}
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void create()} disabled={busy || !name.trim()}>
            {busy ? "Adding…" : "Add chat"}
          </Button>
        </ModalActions>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <FieldGroup>
          <Field
            label="Your website"
            hint="The chat only opens on this website. You can add more later."
            error={error && error.field !== "name" ? error.text : undefined}
          >
            <TextInput
              value={site}
              onChange={(e) => setSite(e.target.value)}
              placeholder="lumenclinics.com"
              inputMode="url"
              autoCapitalize="none"
              autoFocus
            />
          </Field>
          <Field
            label="Name visitors see"
            hint="Shown at the top of the chat."
            error={error?.field === "name" ? error.text : undefined}
          >
            <TextInput value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </Field>
        </FieldGroup>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

const colours = ["#6941c6", "#175cd3", "#0e7490", "#067647", "#b54708", "#c11574", "#b42318", "#1d2939"];

type Draft = WebchatSettings & { name: string };
const draftOf = (ch: ChannelSummary): Draft => ({
  name: ch.displayName,
  ...webchatSettings(ch.providerMeta),
});

/** Settings → Channels → one website chat. */
export function WebsiteChatPage({ id }: { id: string }) {
  const channels = useChannels();
  const ch = channels.data?.find((c) => c.id === id && c.type === "webchat");
  if (channels.isPending)
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  if (!ch)
    return (
      <EmptyState
        icon="website"
        title="This website chat isn't here"
        description="It may belong to another business, or you don't have access to it."
        action={
          <Button asChild variant="outline">
            <Link href="/settings/channels">Back to channels</Link>
          </Button>
        }
      />
    );
  return <Editor key={ch.id} channel={ch} />;
}

function Editor({ channel }: { channel: ChannelSummary }) {
  const canManage = useMe().can("numbers.manage");
  const { branch } = useBranch();
  const qc = useQueryClient();
  const saved = useMemo(() => draftOf(channel), [channel]);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<{ field: string | null; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const off = channel.status !== "active";
  const set = (changes: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...changes }));
    setError(null);
  };
  const errorFor = (field: string) => (error?.field === field ? error.text : undefined);

  // Leaving with changes that aren't saved asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const update = (next: ChannelSummary) => {
    qc.setQueryData<ChannelSummary[]>(keys.channels(), (list) =>
      list?.map((c) => (c.id === next.id ? { ...c, ...next } : c)),
    );
    return next;
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ channel: ChannelSummary }>(`/channels/website/${channel.id}`, {
        method: "PATCH",
        json: draft satisfies WebchatPatch,
      });
      setDraft(draftOf(update(res.channel)));
      notify.success("Saved", { description: "Visitors see it within a minute." });
    } catch (err) {
      const field = fieldOf(err);
      setError({ field, text: errorText(err) });
      if (!field) notify.error("Couldn't save", { description: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const turnOn = async () => {
    setBusy(true);
    try {
      update(
        (await api<{ channel: ChannelSummary }>(`/channels/website/${channel.id}/on`, { method: "POST" }))
          .channel,
      );
      notify.success("The chat is on again");
    } catch (err) {
      notify.error("Couldn't turn it on", { description: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="@container flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <Link
            href="/settings/channels"
            className="inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"
          >
            <Icon name="arrowLeft" size="sm" />
            Channels
          </Link>
          <h2 className="mt-1 flex items-center gap-2 text-lg font-semibold">
            <span className="truncate">{saved.name}</span>
            <Tag>Website chat</Tag>
          </h2>
        </div>
      </div>

      {off ? (
        <Panel className="flex flex-wrap items-center gap-3 border-warning bg-warning-soft">
          <Icon name="warning" className="text-warning" />
          <p className="min-w-0 flex-1 text-sm">
            This chat is switched off: the button doesn't show on your website. Turning it on uses the same
            code.
          </p>
          {canManage ? (
            <Button size="sm" variant="outline" onClick={() => void turnOn()} disabled={busy}>
              Turn it on
            </Button>
          ) : null}
        </Panel>
      ) : null}

      <div className="grid gap-8 @3xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-8">
          {off ? null : <Install channel={channel} />}

          <Section title="Look">
            <Panel>
              <FieldGroup>
                <Field label="Name visitors see" error={errorFor("name")}>
                  <TextInput
                    value={draft.name}
                    onChange={(e) => set({ name: e.target.value })}
                    maxLength={60}
                    disabled={!canManage}
                  />
                </Field>
                <Field label="Colour" error={errorFor("colour")}>
                  {(control) => (
                    <div className="flex flex-wrap items-center gap-2">
                      {colours.map((c) => (
                        <button
                          key={c}
                          type="button"
                          aria-label={`Colour ${c}`}
                          aria-pressed={draft.colour === c}
                          disabled={!canManage}
                          onClick={() => set({ colour: c })}
                          style={{ backgroundColor: c }}
                          className={cn(
                            "size-8 rounded-full outline-none ring-offset-2 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring",
                            draft.colour === c && "ring-2 ring-foreground",
                          )}
                        />
                      ))}
                      <input
                        {...control}
                        type="color"
                        value={draft.colour}
                        disabled={!canManage}
                        onChange={(e) => set({ colour: e.target.value })}
                        aria-label="Your own colour"
                        className="h-9 w-14 cursor-pointer rounded-md border border-input bg-card p-1"
                      />
                    </div>
                  )}
                </Field>
                <Field label="Side of the page">
                  <Segmented
                    aria-label="Side of the page"
                    value={draft.side}
                    disabled={!canManage}
                    onChange={(side) => set({ side })}
                    options={[
                      { value: "left", label: "Left" },
                      { value: "right", label: "Right" },
                    ]}
                  />
                </Field>
              </FieldGroup>
            </Panel>
          </Section>

          <Section title="First words">
            <Panel>
              <FieldGroup>
                <Field label="Greeting" optional error={errorFor("greeting")}>
                  <TextInput
                    value={draft.greeting}
                    onChange={(e) => set({ greeting: e.target.value })}
                    maxLength={300}
                    disabled={!canManage}
                  />
                </Field>
                <Field
                  label="Line under the name"
                  optional
                  hint="For example when they can expect an answer."
                >
                  <TextInput
                    value={draft.note}
                    onChange={(e) => set({ note: e.target.value })}
                    maxLength={80}
                    disabled={!canManage}
                  />
                </Field>
                <Field
                  label="Questions to tap"
                  optional
                  hint="Visitors can tap one instead of typing."
                  error={errorFor("questions")}
                >
                  {(control) => (
                    <div className="flex flex-col gap-2">
                      {Array.from({ length: webchatLimits.questions }, (_, i) => (
                        <TextInput
                          // biome-ignore lint/suspicious/noArrayIndexKey: four fixed places
                          key={i}
                          {...(i === 0 ? control : {})}
                          aria-label={`Question ${i + 1}`}
                          value={draft.questions[i] ?? ""}
                          maxLength={80}
                          placeholder={i === 0 ? "What are your prices?" : undefined}
                          disabled={!canManage}
                          onChange={(e) => {
                            const next = Array.from(
                              { length: webchatLimits.questions },
                              (_, n) => (n === i ? e.target.value : draft.questions[n]) ?? "",
                            );
                            while (next.length && !next.at(-1)) next.pop();
                            set({ questions: next });
                          }}
                        />
                      ))}
                    </div>
                  )}
                </Field>
              </FieldGroup>
            </Panel>
          </Section>

          <Section
            title="Ask before the first message"
            description="Helps your team follow up later. Every required field also makes some visitors leave."
          >
            <Panel className="flex flex-col divide-y py-1">
              {(["name", "email", "phone"] as const).map((k) => (
                <div key={k} className="flex items-center justify-between gap-4 py-2.5">
                  <span className="text-sm font-medium">
                    {{ name: "Name", email: "Email", phone: "Phone number" }[k]}
                  </span>
                  <SelectField<Ask>
                    aria-label={`Ask for ${k}`}
                    value={draft.ask[k]}
                    disabled={!canManage}
                    onValueChange={(v) => set({ ask: { ...draft.ask, [k]: v } })}
                    options={[
                      { value: "no", label: "Don't ask" },
                      { value: "optional", label: "Optional" },
                      { value: "required", label: "Required" },
                    ]}
                    className="w-36"
                  />
                </div>
              ))}
            </Panel>
            <p className="text-[13px] text-muted-foreground">
              Nobody checks what visitors type here, so it never opens another customer's chat or bookings.
            </p>
          </Section>

          <Section title="Websites" description="The chat only opens on these, including their subdomains.">
            <Sites
              sites={draft.sites}
              onChange={(sites) => set({ sites })}
              error={errorFor("sites")}
              disabled={!canManage}
            />
          </Section>
        </div>

        <Preview draft={draft} logo={branch.logoUrl ?? null} />
      </div>

      {canManage && dirty ? (
        <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center gap-2 border-t bg-background px-1 py-3">
          <span className="mr-auto text-[13px] text-muted-foreground">Unsaved changes</span>
          <Button variant="ghost" onClick={() => set(saved)} disabled={busy}>
            Discard
          </Button>
          <Button onClick={() => void save()} disabled={busy || !draft.name.trim()}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Install({ channel }: { channel: ChannelSummary }) {
  const { seenAt, seenOn } = metaOf(channel);
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  const code = `<script src="${origin}/chat.js" data-chat="${channel.externalId}" async></script>`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      notify.error("Couldn't copy", { description: "Select the code and copy it yourself." });
    }
  };
  return (
    <Section
      title="Put it on your website"
      description="Paste this code on every page, just before </body>. In WordPress, Wix, Shopify and Squarespace it goes under custom code or theme footer."
    >
      <Panel className="flex flex-col gap-3">
        <pre className="overflow-x-auto rounded-md border bg-muted/50 px-3 py-2.5 font-mono text-[13px] whitespace-pre-wrap break-all">
          {code}
        </pre>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => void copy()} disabled={!origin}>
            <Icon name={copied ? "check" : "copy"} size="sm" />
            {copied ? "Copied" : "Copy the code"}
          </Button>
          <Button asChild size="sm" variant="outline">
            <a href={`/chat#${channel.externalId}`} target="_blank" rel="noopener noreferrer">
              Try it
              <Icon name="external" size="sm" />
            </a>
          </Button>
          <p className="ml-auto flex items-center gap-1.5 text-[13px]">
            <Icon
              name={seenAt ? "success" : "clock"}
              size="sm"
              className={seenAt ? "text-good" : "text-muted-foreground"}
            />
            <span className={cn(!seenAt && "text-muted-foreground")}>
              {seenAt ? `Last seen on ${seenOn}, ${listTime(seenAt)}` : "Not seen on your website yet"}
            </span>
          </p>
        </div>
        <p className="text-[13px] text-muted-foreground">
          “Try it” opens the chat on a page of its own. You can also share that page as a link, for example if
          you have no website.
        </p>
      </Panel>
    </Section>
  );
}

function Sites({
  sites,
  onChange,
  error,
  disabled,
}: {
  sites: string[];
  onChange: (sites: string[]) => void;
  error?: string;
  disabled: boolean;
}) {
  const [adding, setAdding] = useState("");
  const add = () => {
    const site = adding.trim();
    if (!site) return;
    onChange([...sites.filter((s) => s !== site), site]);
    setAdding("");
  };
  return (
    <Panel className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y">
        {sites.map((s) => (
          <li key={s} className="flex items-center gap-2 py-1.5 text-sm">
            <Icon name="website" size="sm" className="text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{s}</span>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={`Remove ${s}`}
              disabled={disabled || sites.length === 1}
              onClick={() => onChange(sites.filter((x) => x !== s))}
            >
              <Icon name="close" size="sm" />
            </Button>
          </li>
        ))}
      </ul>
      {!disabled && sites.length < webchatLimits.sites ? (
        <form
          className="flex items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Field label="Add a website" hideLabel error={error} className="flex-1">
            <TextInput
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
              placeholder="another-website.com"
              inputMode="url"
              autoCapitalize="none"
            />
          </Field>
          <Button type="submit" variant="outline" disabled={!adding.trim()}>
            Add
          </Button>
        </form>
      ) : null}
    </Panel>
  );
}

const sample = new Date();
sample.setHours(10, 24, 0, 0);
/** A short made-up chat, so the colours and bubbles can be seen. */
const sampleChat: WebchatMessage[] = [
  { id: "p1", from: "visitor", at: sample.toISOString(), text: "Are you open on Saturday?" },
  { id: "p2", from: "business", at: sample.toISOString(), text: "We are! 10 am to 6 pm." },
];

function Preview({ draft, logo }: { draft: Draft; logo: string | null }) {
  const [view, setView] = useState<"new" | "chat">("new");
  return (
    <aside aria-label="Preview" className="flex flex-col gap-3 @3xl:sticky @3xl:top-6 @3xl:self-start">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[15px] font-semibold">Preview</h3>
        <Segmented
          size="sm"
          aria-label="What to preview"
          value={view}
          onChange={setView}
          options={[
            { value: "new", label: "New visitor" },
            { value: "chat", label: "In a chat" },
          ]}
        />
      </div>
      {/* Only to look at: nothing in it can be clicked, reached with the keyboard or read out twice. */}
      <div inert className="light flex flex-col gap-3 rounded-lg border bg-muted p-4">
        <div className="h-[460px] overflow-hidden rounded-2xl border bg-background shadow-lg">
          <ChatWindow
            look={{ ...draft, name: draft.name || "Your business", logo, agent: null, ask: draft.ask }}
            messages={view === "chat" ? sampleChat : []}
            seenId="p1"
            onSend={() => undefined}
          />
        </div>
        <span
          className={cn(
            "flex size-12 items-center justify-center rounded-full text-white shadow-md",
            draft.side === "right" && "self-end",
          )}
          style={{ backgroundColor: draft.colour }}
        >
          <Icon name="message" />
        </span>
      </div>
    </aside>
  );
}
