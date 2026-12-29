"use client";

import { Field } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { Modal, ModalActions } from "@relay/ui/components/modal";
import { Tag } from "@relay/ui/components/tag";
import { TextInput } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { RadioGroup, RadioGroupItem } from "@relay/ui/ui/radio-group";
import { Textarea } from "@relay/ui/ui/textarea";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAgents } from "@/components/agents/queries";
import { keys } from "@/components/inbox/queries";
import type { ChannelSummary } from "@/components/inbox/types";
import { useBranch } from "@/components/shell/branch-context";
import { ApiError, api } from "@/lib/api";

/**
 * Email channels in Settings → Channels. Adding one gives the branch its own Relay address; the
 * business forwards its support address to it. Replying from their own address needs three DNS
 * records (DKIM) on their domain; until those check out, replies go out from the Relay address.
 */

export type EmailMeta = {
  inboundAddress?: string;
  fromAddress?: string | null;
  fromName?: string | null;
  domainStatus?: "pending" | "verified" | "failed" | "not_started" | null;
  domainRecords?: { type: string; name: string; value: string }[];
  domainCheckedAt?: string | null;
  signature?: string | null;
  firstReceivedAt?: string | null;
  receiveMx?: string | null;
};

/** An MX record's value is "10 host": DNS panels ask for the priority and the server separately. */
function splitMx(r: { type: string; value: string }): { value: string; priority: string | null } {
  const m = r.type === "MX" ? /^(\d+)\s+(\S+)$/.exec(r.value.trim()) : null;
  return m ? { value: m[2] as string, priority: m[1] as string } : { value: r.value, priority: null };
}

const emailMeta = (ch: ChannelSummary) => (ch.providerMeta ?? {}) as EmailMeta;

/** One line under an email channel in the list. */
export function emailFacts(ch: ChannelSummary): string[] {
  const m = emailMeta(ch);
  const facts: string[] = [];
  if (!m.firstReceivedAt) facts.push("Waiting for the first email");
  if (m.fromAddress && m.domainStatus !== "verified")
    facts.push("Replies from the Relay address until DNS checks out");
  if (ch.settings?.emailAgent === "draft") facts.push("Your AI agent drafts replies");
  if (ch.settings?.emailAgent === "answer") facts.push("Your AI agent answers");
  return facts;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={`Copy ${label}`}
      onClick={() => {
        void navigator.clipboard.writeText(value).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
    >
      <Icon name={done ? "check" : "copy"} size="sm" />
      {done ? "Copied" : "Copy"}
    </Button>
  );
}

/** "Add email": a name for the inbox and, optionally, the business's own address. */
export function AddEmailDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (channel: ChannelSummary) => void;
}) {
  const { branch } = useBranch();
  const qc = useQueryClient();
  const [fromName, setFromName] = useState("");
  const [fromAddress, setFromAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setFromName(branch.name);
      setFromAddress("");
      setError(null);
    }
  }, [open, branch.name]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ channel: ChannelSummary }>(
        `/channels/email?branch=${encodeURIComponent(branch.id)}`,
        { method: "POST", json: { fromName, ...(fromAddress.trim() ? { fromAddress } : {}) } },
      );
      await qc.invalidateQueries({ queryKey: keys.channels() });
      notify.success("Email inbox added", { description: emailMeta(res.channel).inboundAddress });
      onOpenChange(false);
      onCreated(res.channel);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't add the inbox. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Add email"
      description={`Customers' emails arrive in ${branch.name}'s inbox, and your team replies from Relay.`}
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void create()} disabled={busy || !fromName.trim()}>
            Add inbox
          </Button>
        </ModalActions>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field
          label="Name customers see"
          hint="Shown as the sender of your emails, like “Lumen Clinics Support”."
        >
          <TextInput
            value={fromName}
            onChange={(e) => setFromName(e.target.value)}
            maxLength={80}
            autoFocus
          />
        </Field>
        <Field
          label="Your support address"
          optional
          hint="The address customers write to today, like support@yourshop.com. You can add it later."
          error={error}
        >
          <TextInput
            type="email"
            value={fromAddress}
            onChange={(e) => setFromAddress(e.target.value)}
            placeholder="support@yourshop.com"
          />
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

const statusTag: Record<string, { label: string; tone: "good" | "warning" | "danger" | "plain" }> = {
  verified: { label: "Verified", tone: "good" },
  pending: { label: "Waiting for DNS", tone: "warning" },
  not_started: { label: "Waiting for DNS", tone: "warning" },
  failed: { label: "Records not found", tone: "danger" },
};

/** Everything about one email inbox: forwarding, the business's own address and DNS, the signature. */
export function EmailSettingsDialog({
  channel,
  onOpenChange,
  canManage,
}: {
  channel: ChannelSummary | null;
  onOpenChange: (open: boolean) => void;
  canManage: boolean;
}) {
  const qc = useQueryClient();
  const m = channel ? emailMeta(channel) : {};
  const [fromName, setFromName] = useState("");
  const [fromAddress, setFromAddress] = useState("");
  const [signature, setSignature] = useState("");
  const [emailAgent, setEmailAgent] = useState<EmailAgentMode>("off");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "check" | null>(null);

  useEffect(() => {
    if (!channel) return;
    const meta = emailMeta(channel);
    setFromName(meta.fromName ?? channel.displayName);
    setFromAddress(meta.fromAddress ?? "");
    setSignature(meta.signature ?? "");
    setEmailAgent(channel.settings?.emailAgent ?? "off");
    setError(null);
  }, [channel]);

  if (!channel) return null;
  const inbound = m.inboundAddress ?? "";
  const update = (next: ChannelSummary) =>
    qc.setQueryData<ChannelSummary[]>(keys.channels(), (list) =>
      list?.map((c) => (c.id === next.id ? { ...c, ...next } : c)),
    );

  const save = async () => {
    setBusy("save");
    setError(null);
    try {
      const res = await api<{ channel: ChannelSummary }>(`/channels/email/${channel.id}`, {
        method: "PATCH",
        json: {
          fromName,
          fromAddress: fromAddress.trim() || null,
          signature: signature.trim() || null,
          emailAgent,
        },
      });
      update(res.channel);
      notify.success("Saved", { description: res.channel.displayName });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const check = async () => {
    setBusy("check");
    try {
      const res = await api<{ channel: ChannelSummary }>(`/channels/email/${channel.id}/check-domain`, {
        method: "POST",
      });
      update(res.channel);
      const status = emailMeta(res.channel).domainStatus;
      if (status === "verified")
        notify.success("Your domain is verified", {
          description: "Replies now go out from your own address.",
        });
      else
        notify.info("Not verified yet", {
          description: "DNS changes can take up to an hour. Try again later.",
        });
    } catch (err) {
      notify.error("Couldn't check", { description: err instanceof ApiError ? err.message : undefined });
    } finally {
      setBusy(null);
    }
  };

  const tag = m.fromAddress ? statusTag[m.domainStatus ?? "pending"] : null;
  const sendingFrom = m.domainStatus === "verified" && m.fromAddress ? m.fromAddress : inbound;

  return (
    <Modal
      open={!!channel}
      onOpenChange={onOpenChange}
      size="lg"
      title={channel.displayName}
      description="Email inbox settings"
      footer={
        canManage ? (
          <ModalActions>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button onClick={() => void save()} disabled={busy !== null || !fromName.trim()}>
              Save
            </Button>
          </ModalActions>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-2">
          <h3 className="font-medium">1. Forward your emails to Relay</h3>
          <p className="text-muted-foreground">
            In your email provider, forward everything sent to your support address to this address:
          </p>
          <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
            <code className="min-w-0 flex-1 truncate font-mono text-[13px]">{inbound}</code>
            <CopyButton value={inbound} label="forwarding address" />
          </div>
          <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
            <li>
              <span className="text-foreground">Gmail / Google Workspace:</span> Settings → Forwarding and
              POP/IMAP → Add a forwarding address. Google sends a confirmation code: it arrives in this inbox
              in Relay.
            </li>
            <li>
              <span className="text-foreground">Outlook / Microsoft 365:</span> Settings → Mail → Forwarding →
              Enable forwarding (or an admin adds a mail flow rule).
            </li>
            <li>
              <span className="text-foreground">Others (Zoho, cPanel, GoDaddy):</span> add a forwarder from
              your support address to the address above.
            </li>
          </ul>
          <p className="flex items-center gap-2 text-xs">
            {m.firstReceivedAt ? (
              <>
                <Icon name="check" size="xs" className="text-good" />
                Forwarding works: the first email arrived {new Date(m.firstReceivedAt).toLocaleString()}.
              </>
            ) : (
              <>
                <Icon name="clock" size="xs" className="text-muted-foreground" />
                <span className="text-muted-foreground">
                  Waiting for the first email. Send one to your support address to test it.
                </span>
              </>
            )}
          </p>
          {m.fromAddress && m.receiveMx ? (
            <ReceiveDirectly
              address={m.fromAddress}
              mx={m.receiveMx}
              verified={m.domainStatus === "verified"}
            />
          ) : null}
        </section>

        <section className="flex flex-col gap-3">
          <h3 className="flex items-center gap-2 font-medium">
            2. Reply from your own address
            {tag ? <Tag tone={tag.tone}>{tag.label}</Tag> : null}
          </h3>
          <Field label="Name customers see">
            <TextInput value={fromName} onChange={(e) => setFromName(e.target.value)} disabled={!canManage} />
          </Field>
          <Field
            label="Your support address"
            hint="Gmail and other free addresses can't be used: it needs your own domain."
            error={error}
          >
            <TextInput
              type="email"
              value={fromAddress}
              onChange={(e) => setFromAddress(e.target.value)}
              placeholder="support@yourshop.com"
              disabled={!canManage}
            />
          </Field>
          {m.fromAddress && m.domainRecords?.length ? (
            <div className="flex flex-col gap-2">
              <p className="text-muted-foreground">
                {m.domainStatus === "verified"
                  ? "These records are in place. Keep them: removing them stops replies from your own address."
                  : "Add these records where your domain's DNS is managed (GoDaddy, Cloudflare, Namecheap…), then check. It can take a few minutes after you add them."}
              </p>
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-left text-[13px]">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Name</th>
                      <th className="px-3 py-2 font-medium">Value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {m.domainRecords.map((r) => {
                      const mx = splitMx(r);
                      return (
                        <tr
                          key={`${r.type}-${r.name}-${r.value}`}
                          className="border-t border-border align-top"
                        >
                          <td className="px-3 py-2">{r.type}</td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1">
                              <code className="break-all font-mono">{r.name}</code>
                              <CopyButton value={r.name} label="record name" />
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1">
                              <code className="break-all font-mono">{mx.value}</code>
                              <CopyButton value={mx.value} label="record value" />
                            </div>
                            {mx.priority ? (
                              <p className="text-xs text-muted-foreground">Priority {mx.priority}</p>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {canManage && m.domainStatus !== "verified" ? (
                <div>
                  <Button size="sm" variant="outline" onClick={() => void check()} disabled={busy !== null}>
                    Check again
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Replies go out from <span className="text-foreground">{sendingFrom}</span>.
          </p>
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="font-medium">3. Signature</h3>
          <Field label="Added under every reply" hideLabel>
            <Textarea
              value={signature}
              onChange={(e) => setSignature(e.target.value)}
              rows={4}
              placeholder={"Lumen Clinics\n+971 4 000 0000 · lumenclinics.com"}
              disabled={!canManage}
            />
          </Field>
        </section>

        <EmailAgentChoice value={emailAgent} onChange={setEmailAgent} disabled={!canManage} />
      </div>
    </Modal>
  );
}

type EmailAgentMode = NonNullable<NonNullable<ChannelSummary["settings"]>["emailAgent"]>;

/** What the branch's AI agent does with emails to this inbox, and what's missing before it works. */
function EmailAgentChoice({
  value,
  onChange,
  disabled,
}: {
  value: EmailAgentMode;
  onChange: (value: EmailAgentMode) => void;
  disabled: boolean;
}) {
  const agents = useAgents();
  const list = agents.data?.agents ?? [];
  const live = list.find((a) => a.status === "live");
  const agent = live ?? list.find((a) => a.status !== "paused") ?? list[0];
  const name = agent?.name ?? "Your AI agent";
  const missing = !agents.data
    ? null
    : !agent
      ? "This branch has no AI agent yet, so nothing is written until you create one."
      : value === "answer" && !live
        ? `${name} isn't live, so emails aren't answered or drafted until you put it live.`
        : value === "draft" && agent.status === "paused"
          ? `${name} is paused, so no replies are drafted until you start it again.`
          : null;
  const options: { value: EmailAgentMode; label: string; hint: string }[] = [
    { value: "off", label: "Off", hint: "Your team writes every reply." },
    {
      value: "draft",
      label: "Draft only",
      hint: `${name} writes a reply to each new email. A person checks it and sends it.`,
    },
    {
      value: "answer",
      label: "Answer",
      hint: `${name} answers emails by itself, and hands over when it isn't sure. It writes a draft instead when the sender can't be confirmed, or your team is already in the conversation.`,
    },
  ];
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="font-medium">4. AI agent</h3>
        <p className="text-muted-foreground">
          What {name} does with new emails. Out-of-office replies, newsletters and no-reply addresses are
          always left alone.
        </p>
      </div>
      <RadioGroup
        value={value}
        onValueChange={(v) => onChange(v as EmailAgentMode)}
        disabled={disabled}
        aria-label="What the AI agent does with emails"
      >
        {options.map((o) => (
          <div key={o.value} className="flex items-start gap-3">
            <RadioGroupItem id={`email-agent-${o.value}`} value={o.value} className="mt-0.5" />
            <div className="flex flex-col gap-0.5">
              <label htmlFor={`email-agent-${o.value}`} className="text-sm font-medium">
                {o.label}
              </label>
              <p className="text-[13px] text-muted-foreground">{o.hint}</p>
            </div>
          </div>
        ))}
      </RadioGroup>
      {value !== "off" && missing ? (
        <p className="flex items-start gap-2 rounded-md bg-warning-soft px-3 py-2 text-[13px] text-warning">
          <Icon name="alert" size="sm" className="mt-px shrink-0" />
          <span>
            {missing}{" "}
            <Link href="/agents" className="font-medium underline underline-offset-2">
              Open AI agent
            </Link>
          </span>
        </p>
      ) : null}
      {value !== "off" ? (
        <p className="text-xs text-muted-foreground">Each reply or draft uses 1 AI credit.</p>
      ) : null}
    </section>
  );
}

/**
 * Instead of forwarding: the business points its domain's MX at Amazon SES, so email to its own
 * address reaches Relay directly. Only for a domain used for nothing else, since every mailbox on it
 * moves to Relay, and only once the domain is verified (that is what proves it is theirs).
 */
function ReceiveDirectly({ address, mx, verified }: { address: string; mx: string; verified: boolean }) {
  const [open, setOpen] = useState(false);
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return (
    <div className="mt-1 rounded-md border border-border">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span>
          <span className="font-medium">Or receive directly at {address}</span>
          <span className="block text-xs text-muted-foreground">
            No forwarding: for a domain you don't use for any other email.
          </span>
        </span>
        <Icon
          name="chevronDown"
          size="xs"
          className={`text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open ? (
        <div className="flex flex-col gap-2 border-t border-border px-3 py-3">
          <p className="text-muted-foreground">
            Replace the MX records of <span className="text-foreground">{domain}</span> with this one. All
            email to {domain} then comes to Relay, and only {address} lands in this inbox: other addresses on{" "}
            {domain} stop receiving email, so don't do this if your team has mailboxes there.
          </p>
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Name</th>
                  <th className="px-3 py-2 font-medium">Value</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t border-border align-top">
                  <td className="px-3 py-2">MX</td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <code className="break-all font-mono">{domain}</code>
                      <CopyButton value={domain} label="record name" />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      The domain itself (often "@" or left empty)
                    </p>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <code className="break-all font-mono">{mx}</code>
                      <CopyButton value={mx} label="record value" />
                    </div>
                    <p className="text-xs text-muted-foreground">Priority 10</p>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="flex items-center gap-2 text-xs">
            {verified ? (
              <>
                <Icon name="check" size="xs" className="text-good" />
                Your domain is verified: once the MX record is in place, email to {address} arrives here.
              </>
            ) : (
              <>
                <Icon name="clock" size="xs" className="text-muted-foreground" />
                <span className="text-muted-foreground">
                  Works once your domain is verified (step 2). Until then, email sent directly is not
                  delivered.
                </span>
              </>
            )}
          </p>
        </div>
      ) : null}
    </div>
  );
}
