"use client";

import { Icon } from "@relay/ui/components/icon";
import { Button } from "@relay/ui/ui/button";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { clockTime, dayLabel, failureText, fileSize } from "./format";
import type { Attachment, Message } from "./types";

/*
 * An email in the thread. Emails aren't chat bubbles: each is a card with who wrote it, the subject and
 * what they wrote (the quoted history cut off). "Show full email" opens the original HTML in a sandbox:
 * no scripts, links open in a new tab, and pictures from the internet stay blocked until asked for
 * (they tell the sender the email was opened, and can track the reader).
 */

type Addr = { address: string; name: string | null };
type EmailFile = { providerMediaId: string; contentId: string | null; inline: boolean };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const addrs = (v: unknown): Addr[] =>
  Array.isArray(v) ? v.filter((a): a is Addr => !!a && typeof (a as Addr).address === "string") : [];
const nameOf = (a: Addr) => a.name?.trim() || a.address;

/** Outbound status in words: emails have no ticks. */
function statusWord(m: Message): string | null {
  if (m.direction !== "outbound") return null;
  switch (m.status) {
    case "queued":
    case "sending":
      return "Sending…";
    case "accepted":
    case "sent":
      return "Sent";
    case "delivered":
      return "Delivered";
    case "read":
      return "Opened";
    default:
      return null;
  }
}

export function EmailMessage({ message: m, onRetry }: { message: Message; onRetry?: (m: Message) => void }) {
  const c = m.content;
  const out = m.direction === "outbound";
  const from = (c.from as Addr | undefined) ?? null;
  const to = addrs(c.to);
  const cc = addrs(c.cc);
  const subject = str(c.subject) ?? "(no subject)";
  const text = str(c.text) ?? "";
  const fullText = str(c.fullText);
  const html = str(c.html);
  const [full, setFull] = useState(false);
  const files = (Array.isArray(c.attachments) ? c.attachments : []) as EmailFile[];
  // Inline pictures (logos, signatures) show inside the full email, not as files.
  const inlineRefs = new Set(files.filter((f) => f.inline && f.contentId).map((f) => f.providerMediaId));
  const listed = m.attachments.filter((a) => !(a.emailRef && inlineRefs.has(a.emailRef)));
  const status = statusWord(m);
  // Our own emails show whole already (the text is what was written, plus the signature).
  const hasMore = !out && (!!html || (!!fullText && fullText.trim() !== text.trim()));
  const sender = out ? (m.sender.name ?? "You") : from ? nameOf(from) : "Customer";

  return (
    <div className="px-1 py-1" data-message-id={m.id}>
      <article
        className={cn(
          "rounded-lg border bg-card text-sm shadow-xs",
          out ? "border-primary/20 bg-primary/[0.03]" : "border-border",
          m.pending && "opacity-80",
          m.status === "failed" && "border-destructive/40",
        )}
      >
        <header className="flex items-start gap-3 border-b border-border/70 px-4 py-2.5">
          <span
            className={cn(
              "mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full",
              out ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
            )}
          >
            <Icon name={out ? "reply" : "mail"} size="sm" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2">
              <span className="truncate font-medium">{sender}</span>
              {!out && from && from.name ? (
                <span className="truncate text-xs text-muted-foreground">{from.address}</span>
              ) : null}
              <span
                className="ml-auto shrink-0 text-xs text-muted-foreground"
                title={new Date(m.sentAt).toLocaleString()}
              >
                {dayLabel(m.sentAt) === "Today"
                  ? clockTime(m.sentAt)
                  : `${dayLabel(m.sentAt)}, ${clockTime(m.sentAt)}`}
              </span>
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {to.length ? <>to {to.map(nameOf).join(", ")}</> : out ? "to the customer" : null}
              {cc.length ? <> · cc {cc.map(nameOf).join(", ")}</> : null}
            </p>
          </div>
        </header>

        <div className="flex flex-col gap-2 px-4 py-3">
          <p className="font-medium">{subject}</p>
          {c.automatic === true ? (
            <p className="text-xs text-muted-foreground">
              Automatic email (out of office, delivery report or a mailing list)
            </p>
          ) : null}
          {full && html ? (
            <EmailFrame
              html={html}
              files={files}
              attachments={m.attachments}
              truncated={c.htmlTruncated === true}
            />
          ) : full && fullText ? (
            <p className="whitespace-pre-wrap break-words">{fullText}</p>
          ) : text ? (
            <p className="whitespace-pre-wrap break-words">{text}</p>
          ) : !listed.length ? (
            <p className="text-muted-foreground italic">No text</p>
          ) : null}
          {hasMore ? (
            <div>
              <Button variant="link" size="xs" className="h-auto p-0" onClick={() => setFull((v) => !v)}>
                {full ? "Show less" : "Show full email"}
              </Button>
            </div>
          ) : null}
          {listed.length ? (
            <div className="flex flex-wrap gap-2 pt-1">
              {listed.map((a) => (
                <FileChip key={a.id} file={a} />
              ))}
            </div>
          ) : null}
        </div>

        {status || m.status === "failed" ? (
          <footer className="flex flex-wrap items-center gap-x-2 border-t border-border/70 px-4 py-1.5 text-xs">
            {m.status === "failed" ? (
              <>
                <span className="text-destructive">{failureText(m)}</span>
                {onRetry ? (
                  <Button
                    variant="link"
                    size="xs"
                    className="h-auto p-0 text-destructive"
                    onClick={() => onRetry(m)}
                  >
                    Try again
                  </Button>
                ) : null}
              </>
            ) : (
              <span className="text-muted-foreground">{status}</span>
            )}
          </footer>
        ) : null}
      </article>
    </div>
  );
}

function FileChip({ file: a }: { file: Attachment }) {
  const ready = a.status === "stored";
  return (
    <a
      href={ready ? a.url : undefined}
      target="_blank"
      rel="noreferrer"
      aria-disabled={!ready}
      className={cn(
        "flex max-w-60 items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-muted",
        !ready && "pointer-events-none opacity-70",
      )}
    >
      <Icon
        name={a.status === "failed" ? "alert" : !ready ? "loading" : a.kind === "image" ? "image" : "file"}
        size="sm"
        className="shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 truncate">{a.fileName ?? "File"}</span>
      {a.sizeBytes ? <span className="shrink-0 text-muted-foreground">{fileSize(a.sizeBytes)}</span> : null}
    </a>
  );
}

/**
 * The original email in a sandboxed frame. The frame can't run scripts; it may share our origin only so
 * we can size it to its content. A content policy inside it blocks remote pictures until "Show pictures".
 */
function EmailFrame({
  html,
  files,
  attachments,
  truncated,
}: {
  html: string;
  files: EmailFile[];
  attachments: Attachment[];
  truncated: boolean;
}) {
  const [remote, setRemote] = useState(false);
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const hasRemote = /<img[^>]+src=["']?https?:/i.test(html) || /url\(\s*["']?https?:/i.test(html);

  const doc = useMemo(() => {
    // cid: pictures point at the copies Relay keeps.
    let body = html;
    for (const f of files) {
      if (!f.contentId) continue;
      const file = attachments.find((a) => a.emailRef === f.providerMediaId && a.status === "stored");
      if (!file) continue;
      const cid = f.contentId.replace(/^<|>$/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      body = body.replace(new RegExp(`cid:${cid}`, "gi"), file.url);
    }
    const img = remote ? "img-src * data: blob:" : "img-src 'self' data: blob:";
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${img}; style-src 'unsafe-inline'; font-src data:"><base target="_blank"><style>html,body{margin:0;padding:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2328;word-wrap:break-word;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%}blockquote{margin:0 0 0 .5em;padding-left:.75em;border-left:2px solid #d0d7de;color:#57606a}</style></head><body>${body}</body></html>`;
  }, [html, files, attachments, remote]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: measure again whenever the document changes
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    const measure = () => {
      const h = frame.contentDocument?.documentElement?.scrollHeight;
      if (h) setHeight(Math.min(Math.max(h + 4, 60), 4000));
    };
    frame.addEventListener("load", measure);
    const t = window.setTimeout(measure, 300);
    return () => {
      frame.removeEventListener("load", measure);
      window.clearTimeout(t);
    };
  }, [doc]);

  return (
    <div className="flex flex-col gap-2">
      {hasRemote && !remote ? (
        <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-1.5 text-xs text-muted-foreground">
          <Icon name="eye" size="xs" />
          Pictures from the internet are hidden. Showing them tells the sender you opened the email.
          <Button variant="link" size="xs" className="ml-auto h-auto p-0" onClick={() => setRemote(true)}>
            Show pictures
          </Button>
        </div>
      ) : null}
      <iframe
        ref={ref}
        title="Full email"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        srcDoc={doc}
        style={{ height }}
        className="w-full rounded-md border border-border bg-white"
      />
      {truncated ? (
        <p className="text-xs text-muted-foreground">This email was very long; the end is cut off.</p>
      ) : null}
    </div>
  );
}
