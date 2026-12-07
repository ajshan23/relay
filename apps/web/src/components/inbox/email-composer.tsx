"use client";

import { Icon } from "@relay/ui/components/icon";
import { TextArea } from "@relay/ui/components/text-input";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { Spinner } from "@relay/ui/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@relay/ui/ui/tooltip";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { fileSize } from "./format";
import { upload as uploadFile, useMessages, useSendEmail } from "./queries";
import type { ConversationDetail, Upload } from "./types";

/*
 * Writing an email: the subject starts as "Re: <their subject>", cc/bcc open on demand, and files go
 * along (up to 10, 25 MB together). The reply is threaded under their latest email by the server, and the
 * inbox's signature goes under it. Ctrl/⌘ + Enter sends; Enter is a new line, as in any mail app.
 */

const MAX_FILES = 10;
const MAX_TOTAL = 25 * 1024 * 1024;

type Pending = { key: string; file: File; upload: Upload | null; error: string | null };

const splitAddresses = (v: string) =>
  v
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);

function replySubject(subject: string) {
  const s = subject.trim();
  if (!s) return "";
  return /^(re|aw|sv|antw)\s*:/i.test(s) ? s : `Re: ${s}`;
}

export function EmailComposer({
  detail,
  modeSwitch,
  dropped,
  onDroppedHandled,
}: {
  detail: ConversationDetail;
  /** The Reply / Note switch from the chat composer. */
  modeSwitch: ReactNode;
  dropped: File | null;
  onDroppedHandled: () => void;
}) {
  const id = detail.conversation.id;
  const send = useSendEmail(id);
  const history = useMessages(id);
  const lastSubject =
    history.data?.pages
      .flatMap((p) => p.messages)
      .filter((m) => m.type === "email" && typeof m.content.subject === "string")
      .at(-1)?.content.subject ?? "";
  const defaultSubject = replySubject(String(lastSubject));

  const [subject, setSubject] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [showCc, setShowCc] = useState(false);
  const [files, setFiles] = useState<Pending[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLTextAreaElement>(null);

  // A fresh email per conversation; the body draft is kept while switching chats.
  useEffect(() => {
    setText(sessionStorage.getItem(`relay.email-draft.${id}`) ?? "");
    setSubject(null);
    setCc("");
    setBcc("");
    setShowCc(false);
    setFiles([]);
  }, [id]);
  useEffect(() => {
    try {
      if (text) sessionStorage.setItem(`relay.email-draft.${id}`, text);
      else sessionStorage.removeItem(`relay.email-draft.${id}`);
    } catch {
      // Storage unavailable: the draft just isn't kept.
    }
  }, [id, text]);

  async function attach(list: File[]) {
    let total = files.reduce((n, f) => n + f.file.size, 0);
    for (const file of list) {
      if (files.length + 1 > MAX_FILES) {
        notify.error(`Up to ${MAX_FILES} files on one email`);
        return;
      }
      if (total + file.size > MAX_TOTAL) {
        notify.error(`${file.name} is too large`, {
          description: `Files on one email can be up to ${fileSize(MAX_TOTAL)} together.`,
        });
        continue;
      }
      total += file.size;
      const key = `${file.name}-${file.size}-${Date.now()}-${Math.random()}`;
      setFiles((fs) => [...fs, { key, file, upload: null, error: null }]);
      try {
        const up = await uploadFile(id, file);
        setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, upload: up } : f)));
      } catch (err) {
        const message = err instanceof ApiError ? err.message : "The upload failed. Check your connection.";
        setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, error: message } : f)));
      }
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: attach reads the latest state on each drop
  useEffect(() => {
    if (!dropped) return;
    void attach([dropped]);
    onDroppedHandled();
  }, [dropped]);

  const uploading = files.some((f) => !f.upload && !f.error);
  const broken = files.some((f) => f.error);
  const canSend = !send.isPending && !uploading && !broken && (!!text.trim() || files.length > 0);

  function submit() {
    if (!canSend) return;
    const input = {
      subject: subject ?? defaultSubject,
      text: text.trim(),
      cc: splitAddresses(cc),
      bcc: splitAddresses(bcc),
      uploadIds: files.flatMap((f) => (f.upload ? [f.upload.id] : [])),
    };
    send.mutate(input, {
      onSuccess: () => {
        setText("");
        setFiles([]);
        setCc("");
        setBcc("");
        setShowCc(false);
        setSubject(null);
      },
      onError: (err) =>
        notify.error("Email not sent", {
          description: err instanceof ApiError ? err.message : "Check your connection and try again.",
        }),
    });
  }

  const to = detail.contact?.identities.find((i) => i.channelType === "email");
  const toAddress = to?.username ?? detail.conversation.title;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-col rounded-lg border bg-card transition-colors focus-within:border-primary">
        <div className="flex items-center gap-2 border-b border-border/70 px-3 py-1.5 text-sm">
          <span className="w-14 shrink-0 text-muted-foreground">To</span>
          <span className="min-w-0 flex-1 truncate">{toAddress}</span>
          {!showCc ? (
            <Button variant="link" size="xs" className="h-auto p-0" onClick={() => setShowCc(true)}>
              Cc / Bcc
            </Button>
          ) : null}
        </div>
        {showCc ? (
          <>
            <AddressRow label="Cc" value={cc} onChange={setCc} autoFocus />
            <AddressRow label="Bcc" value={bcc} onChange={setBcc} />
          </>
        ) : null}
        <label className="flex items-center gap-2 border-b border-border/70 px-3 py-1.5 text-sm">
          <span className="w-14 shrink-0 text-muted-foreground">Subject</span>
          <input
            value={subject ?? defaultSubject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject"
            maxLength={500}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </label>
        <label htmlFor="email-body" className="sr-only">
          Email
        </label>
        <TextArea
          id="email-body"
          ref={body}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          minRows={3}
          maxRows={14}
          placeholder={`Write to ${detail.conversation.title}`}
          className="border-0 bg-transparent px-3 py-2 shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        {files.length ? (
          <div className="flex flex-wrap gap-2 px-3 pb-2">
            {files.map((f) => (
              <span
                key={f.key}
                className="flex max-w-64 items-center gap-2 rounded-md border border-border px-2 py-1 text-xs"
              >
                {f.upload ? (
                  <Icon name="file" size="sm" className="shrink-0 text-muted-foreground" />
                ) : f.error ? (
                  <Icon name="alert" size="sm" className="shrink-0 text-destructive" />
                ) : (
                  <Spinner className="size-3.5" />
                )}
                <span className="min-w-0 truncate" title={f.error ?? undefined}>
                  {f.file.name}
                </span>
                <span className={f.error ? "shrink-0 text-destructive" : "shrink-0 text-muted-foreground"}>
                  {f.error ? "Failed" : fileSize(f.file.size)}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${f.file.name}`}
                  onClick={() => setFiles((fs) => fs.filter((x) => x.key !== f.key))}
                  className="rounded-sm text-muted-foreground hover:text-foreground"
                >
                  <Icon name="close" size="xs" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="flex items-center gap-1 px-2 pb-2">
          {modeSwitch}
          <input
            ref={picker}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const list = [...(e.target.files ?? [])];
              e.target.value = "";
              if (list.length) void attach(list);
            }}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Attach files"
                disabled={files.length >= MAX_FILES}
                onClick={() => picker.current?.click()}
              >
                <Icon name="attach" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Attach files (up to 25 MB together)</TooltipContent>
          </Tooltip>
          <Button type="button" size="sm" className="ml-auto" disabled={!canSend} onClick={submit}>
            {send.isPending ? <Spinner /> : <Icon name="send" />}
            Send email
          </Button>
        </div>
      </div>
      <p className="hidden px-1 text-[11px] text-muted-foreground sm:block">
        Ctrl / ⌘ + Enter to send · your signature is added under the email · drop files to attach them
      </p>
    </div>
  );
}

function AddressRow({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <label className="flex items-center gap-2 border-b border-border/70 px-3 py-1.5 text-sm">
      <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="name@company.com, another@company.com"
        // biome-ignore lint/a11y/noAutofocus: opened on purpose by "Cc / Bcc"
        autoFocus={autoFocus}
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}
