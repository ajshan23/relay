"use client";

import { callLabel } from "@relay/core/inbox";
import { Icon } from "@relay/ui/components/icon";
import { Person } from "@relay/ui/components/person";
import { Button } from "@relay/ui/ui/button";
import { Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "@relay/ui/ui/message";
import { Popover, PopoverContent, PopoverTrigger } from "@relay/ui/ui/popover";
import { type ReactNode, useState } from "react";
import { CallDetails } from "@/components/calls/call-details";
import { useBranch } from "@/components/shell/branch-context";
import { ChatBubble } from "@/components/ui/whatsapp/chat-bubble";
import { ContactBubble } from "@/components/ui/whatsapp/contact-bubble";
import { FileAttachmentBubble } from "@/components/ui/whatsapp/file-attachment-bubble";
import { ImageBubble } from "@/components/ui/whatsapp/image-bubble";
import { LocationBubble } from "@/components/ui/whatsapp/location-bubble";
import type { MessageStatus } from "@/components/ui/whatsapp/message-status";
import { MessageText } from "@/components/ui/whatsapp/message-text";
import { ReactionsDisplay } from "@/components/ui/whatsapp/reaction";
import { ReplyPreview } from "@/components/ui/whatsapp/reply-preview";
import { StickerBubble } from "@/components/ui/whatsapp/sticker-bubble";
import { TemplateBubble, type TemplateButton } from "@/components/ui/whatsapp/template-bubble";
import { UnsupportedMessageBubble } from "@/components/ui/whatsapp/unsupported-message-bubble";
import { VideoBubble } from "@/components/ui/whatsapp/video-bubble";
import { VoiceMessageBubble } from "@/components/ui/whatsapp/voice-message-bubble";
import { cn } from "@/lib/utils";
import { EmailMessage } from "./email-message";
import { clockTime, failureText, fileSize, kindWord } from "./format";
import type { Message as Msg } from "./types";

/*
 * Renders one message with the wa-ui bubbles (components/ui/whatsapp, MIT). Relay's own behaviour sits
 * around them: avatars and names in groups, the reply button, reactions, failures with "Try again".
 */

type Props = {
  message: Msg;
  /** Deletes an internal note; given only for notes the viewer may delete. */
  onDeleteNote?: (m: Msg) => void;
  /** First message of a run from the same sender: shows the name (and avatar in groups). */
  first: boolean;
  /** Last message of a run: the bubble gets its tail. */
  last: boolean;
  isGroup: boolean;
  onRetry?: (m: Msg) => void;
  onReply?: (m: Msg) => void;
  /** React with an emoji, or "" to take our reaction away. Only while the reply window is open. */
  onReact?: (m: Msg, emoji: string) => void;
};

/** Relay's delivery states → the bubble's ticks. Inbound messages show none. */
function tickStatus(m: Msg): MessageStatus | undefined {
  if (m.direction === "inbound") return undefined;
  switch (m.status) {
    case "queued":
    case "sending":
      return "sending";
    case "delivered":
      return "delivered";
    case "read":
    case "played":
      return "read";
    case "failed":
      return "failed";
    default:
      return "sent";
  }
}

/** Group members' names get a steady colour each, so a busy group is easy to follow. */
const memberColours = ["#1f7aec", "#06a88e", "#d97706", "#e11d74", "#7c3aed", "#0891b2"];
function memberColour(key: string) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return memberColours[h % memberColours.length];
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

/** "@[Priya Shah](user_1)" in a note, shown as a highlighted "@Priya Shah". */
function NoteText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(/@\[([^\]]{1,80})\]\(([\w-]{1,60})\)/g)) {
    const at = match.index ?? 0;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(
      <span
        key={at}
        className="rounded bg-amber-500/20 px-0.5 font-medium text-amber-900 dark:text-amber-200"
      >
        @{match[1]}
      </span>,
    );
    last = at + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <p className="text-sm whitespace-pre-wrap break-words">{parts}</p>;
}

/** An internal note: for the team only, never sent to the customer. */
function NoteCard({ message: m, onDelete }: { message: Msg; onDelete?: (m: Msg) => void }) {
  return (
    <div className="group/row px-1 py-1" data-message-id={m.id}>
      <div className="mx-auto w-full max-w-xl rounded-lg border border-amber-300/70 bg-amber-50 px-3 py-2 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-50">
        <div className="mb-1 flex items-center gap-1.5 text-xs text-amber-800 dark:text-amber-200/80">
          <Icon name="lock" size="xs" />
          <span className="font-medium">
            Note · {m.sender.name ?? (m.senderType === "bot" ? "Automation" : "Teammate")}
          </span>
          <span>· only your team sees this</span>
          <span className="ml-auto tabular-nums">{clockTime(m.sentAt)}</span>
          {onDelete && !m.pending ? (
            <button
              type="button"
              aria-label="Delete note"
              onClick={() => onDelete(m)}
              className="inline-flex size-5 items-center justify-center rounded opacity-0 outline-none group-hover/row:opacity-100 hover:bg-amber-500/20 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <Icon name="delete" size="xs" />
            </button>
          ) : null}
        </div>
        <NoteText text={str(m.content.text) ?? ""} />
      </div>
    </div>
  );
}

/** The AI agent's hand-over, from its note: the reason, then the summary it wrote for the team. */
export function handoffOf(m: Msg): { reason: string; summary: string; call: boolean } | null {
  if (m.type !== "note" || m.senderType !== "ai_agent") return null;
  const text = str(m.content.text) ?? "";
  // "Mira handed this chat over: <reason>.\n<summary>" (older notes have only this text).
  const match = text.match(/^.+? handed this (chat|call) over: ([\s\S]*)$/);
  const marked = m.content.handoff as { reason?: unknown; call?: unknown } | undefined;
  if (!match && !marked) return null;
  const [first = "", ...rest] = (match?.[2] ?? "").split("\n");
  return {
    reason: str(marked?.reason) ?? first.replace(/\.$/, ""),
    summary: rest.join("\n").trim(),
    call: marked?.call === true || match?.[1] === "call",
  };
}

/** "Mira handed this chat to the team": a line in the conversation with the agent's summary under it. */
function HandoffCard({
  message: m,
  handoff,
}: {
  message: Msg;
  handoff: NonNullable<ReturnType<typeof handoffOf>>;
}) {
  const name = m.sender.name ?? "The AI agent";
  return (
    <div className="px-1 py-1.5" data-message-id={m.id}>
      <div className="mx-auto flex w-full max-w-xl flex-col gap-1 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2">
        <div className="flex items-start gap-1.5 text-sm font-medium text-warning">
          <Icon name="handoff" size="sm" className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {name} handed this {handoff.call ? "call" : "chat"} to the team
            {handoff.reason ? `: ${handoff.reason.charAt(0).toLowerCase()}${handoff.reason.slice(1)}` : ""}
          </span>
          <span className="shrink-0 text-xs font-normal tabular-nums">{clockTime(m.sentAt)}</span>
        </div>
        {handoff.summary ? (
          <p className="pl-5.5 text-sm whitespace-pre-wrap break-words text-foreground/80">
            {handoff.summary}
          </p>
        ) : null}
        <p className="flex items-center gap-1 pl-5.5 text-xs text-muted-foreground">
          <Icon name="lock" size="xs" />
          Only your team sees this
        </p>
      </div>
    </div>
  );
}

/** A voice call in the chat: a small centred line saying how it went. */
function CallCard({ message: m }: { message: Msg }) {
  const status = str(m.content.status) ?? "ended";
  const out = m.direction === "outbound";
  const sec = typeof m.content.durationSec === "number" ? m.content.durationSec : null;
  const person = (out ? m.content.placedBy : m.content.answeredBy) as
    | { name?: string | null }
    | null
    | undefined;
  const by = person?.name ?? null;
  const missed = status === "missed" || status === "rejected" || status === "failed";
  const label = callLabel(m.content);
  const [open, setOpen] = useState(false);
  const callId = str(m.content.callId);
  // Recorded: WhatsApp sent the audio (a file on this entry), the transcript or a summary.
  const kept =
    !!callId && (m.attachments.length > 0 || m.content.transcriptReady === true || !!m.content.summary);
  const detail = [
    status === "ended" && sec !== null
      ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`
      : null,
    by && (status === "ended" || status === "active") ? (out ? `by ${by}` : `answered by ${by}`) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="px-1 py-1" data-message-id={m.id}>
      <div
        className={cn(
          "mx-auto flex w-fit max-w-full items-center gap-2 rounded-full border px-3 py-1.5 text-sm",
          missed ? "border-destructive/30 text-destructive" : "bg-muted/50 text-foreground",
        )}
      >
        <Icon name={missed ? "phoneMissed" : out ? "phone" : "phoneIncoming"} size="xs" />
        <span className="font-medium">{label}</span>
        {detail ? <span className="text-muted-foreground">· {detail}</span> : null}
        <span className="text-xs text-muted-foreground tabular-nums">{clockTime(m.sentAt)}</span>
        {kept ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-primary outline-none hover:bg-primary/10 focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Icon name="play" size="xs" />
            {open ? "Hide" : "Recording & transcript"}
          </button>
        ) : null}
      </div>
      {open && callId ? (
        <CallDetails
          callId={callId}
          teamName={by ?? "Team"}
          customerName={(!out ? m.sender.name : null) ?? "Customer"}
        />
      ) : null}
    </div>
  );
}

/** The customer's answer to "May we call you?": a small centred line. */
function CallPermissionLine({ message: m }: { message: Msg }) {
  const data = (m.content.data ?? {}) as {
    is_permanent?: boolean;
    expiration_timestamp?: string | number;
    response_source?: string;
  };
  const accepted = m.content.response === "accept";
  const until = Number(data.expiration_timestamp ?? 0);
  const label = accepted
    ? data.is_permanent
      ? "Allowed you to call them"
      : until
        ? `Allowed calls until ${new Date(until * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`
        : "Allowed calls for 7 days"
    : data.response_source === "automatic"
      ? "Call permission ended (4 calls in a row weren't answered)"
      : "Didn't allow calls";
  return (
    <div className="px-1 py-1" data-message-id={m.id}>
      <div
        className={cn(
          "mx-auto flex w-fit max-w-full items-center gap-2 rounded-full border px-3 py-1.5 text-sm",
          accepted ? "bg-muted/50" : "border-destructive/30 text-destructive",
        )}
      >
        <Icon name={accepted ? "phone" : "phoneOff"} size="xs" />
        <span className="font-medium">{label}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{clockTime(m.sentAt)}</span>
      </div>
    </div>
  );
}

export function MessageBubble({
  message: m,
  first,
  last,
  isGroup,
  onRetry,
  onReply,
  onReact,
  onDeleteNote,
}: Props) {
  if (m.type === "note") {
    const handoff = handoffOf(m);
    return handoff ? (
      <HandoffCard message={m} handoff={handoff} />
    ) : (
      <NoteCard message={m} onDelete={onDeleteNote} />
    );
  }
  if (m.type === "call") return <CallCard message={m} />;
  if (m.type === "email") return <EmailMessage message={m} onRetry={onRetry} />;
  if (m.type === "interactive" && m.content.kind === "call_permission_reply")
    return <CallPermissionLine message={m} />;
  const out = m.direction === "outbound";
  const failed = m.status === "failed";
  const memberName = isGroup && !out ? (m.sender.name ?? "Member") : null;
  // Teammates' names sit above their runs; text bubbles show group members' names inside.
  const nameAbove = first && ((out && !!m.sender.name) || (!!memberName && m.type !== "text"));
  const outsideReactions = m.reactions.length > 0 && m.type !== "text";
  return (
    <Message align={out ? "end" : "start"} className="group/row px-1" data-message-id={m.id}>
      {isGroup && !out ? (
        <MessageAvatar className={cn("size-8 self-end", !last && "invisible")}>
          <Person name={m.sender.name ?? "?"} size="md" decorative />
        </MessageAvatar>
      ) : null}
      <MessageContent className="gap-0.5">
        {nameAbove ? (
          <MessageHeader
            className={cn("px-1", out && "justify-end")}
            style={memberName ? { color: memberColour(m.sender.id ?? memberName) } : undefined}
          >
            {out && m.sender.kind === "ai_agent" ? (
              <span className="inline-flex items-center gap-1 font-medium text-ai-foreground">
                <Icon name="sparkles" size="xs" />
                {m.sender.name}
                <span className="font-normal opacity-80">· AI agent</span>
              </span>
            ) : out ? (
              m.sender.name
            ) : (
              memberName
            )}
          </MessageHeader>
        ) : null}
        {/* Every bubble kind sits on its sender's side (only the text bubble aligns itself), with the
            reply button right next to it. The width limit is ours, so the library's 60% is lifted. */}
        <div
          className={cn("flex w-full min-w-0", out ? "justify-end" : "justify-start")}
          style={{ "--wa-msg-max-width": "100%" } as React.CSSProperties}
        >
          <div
            className={cn(
              "flex max-w-[min(85%,34rem)] min-w-0 items-center gap-1",
              out && "flex-row-reverse",
            )}
          >
            <div className={cn("relative min-w-0", m.pending && "opacity-80")}>
              <AdReferral message={m} />
              <Body message={m} last={last} first={first} memberName={memberName} />
              {outsideReactions ? (
                <div className={cn("absolute -bottom-3 z-10", out ? "right-3" : "left-3")}>
                  <ReactionsDisplay reactions={m.reactions.map((r) => ({ emoji: r.emoji }))} />
                </div>
              ) : null}
            </div>
            {onReact && !m.pending && !failed && (!out || !["queued", "sending"].includes(m.status)) ? (
              <ReactButton message={m} onReact={onReact} />
            ) : null}
            {onReply && !m.pending ? (
              <button
                type="button"
                aria-label="Reply to this message"
                onClick={() => onReply(m)}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity outline-none group-hover/row:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <Icon name="reply" size="sm" />
              </button>
            ) : null}
          </div>
        </div>
        {outsideReactions ? <div className="h-3" /> : null}
        {failed ? (
          <MessageFooter className="flex-wrap gap-x-2 px-1 text-destructive">
            <span className="font-normal">{failureText(m)}</span>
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
          </MessageFooter>
        ) : null}
      </MessageContent>
    </Message>
  );
}

/** The quoted message shown above a reply. */
function quoteOf(m: Msg): ReactNode {
  if (!m.replyTo) return null;
  const t = m.replyTo.type;
  const mediaType =
    t === "contacts"
      ? "contact"
      : (["image", "video", "audio", "document", "sticker", "location"] as const).find((x) => x === t);
  return (
    <ReplyPreview
      author={m.replyTo.direction === "outbound" ? "You" : (m.replyTo.senderName ?? "Customer")}
      body={m.replyTo.text ?? kindWord(t)}
      mediaType={mediaType}
    />
  );
}

function Body({
  message: m,
  last,
  first,
  memberName,
}: {
  message: Msg;
  last: boolean;
  first: boolean;
  memberName: string | null;
}) {
  const variant = m.direction === "outbound" ? "outgoing" : "incoming";
  const branchName = useBranch().branch.name;
  const c = m.content;
  const file = m.attachments[0];
  const ready = file?.status === "stored" ? file.url : undefined;
  const media = c.media as Record<string, unknown> | undefined;
  const caption = str(c.caption) ?? str(media?.caption) ?? undefined;
  const common = { variant, timestamp: clockTime(m.sentAt), status: tickStatus(m), showTail: last } as const;
  const quote = quoteOf(m);

  // Media still downloading (or failed) shows a calm note in a normal bubble. Files an app sent through
  // the developer API have no copy in Relay, so the bubble says what went out instead.
  const pendingMedia = (what: string) => (
    <ChatBubble {...common}>
      {quote}
      {c.notStored === true ? (
        <span className="flex flex-col gap-1">
          <span className="flex items-center gap-2 text-wa-text-secondary">
            <Icon name="attach" size="sm" />
            {str(media?.fileName) ?? what} sent by an app
          </span>
          {caption ? <MessageText text={caption} /> : null}
        </span>
      ) : (
        <span className="flex items-center gap-2 text-wa-text-secondary">
          <Icon name={file?.status === "failed" ? "alert" : "loading"} size="sm" />
          {file?.status === "failed"
            ? `${what} couldn't be downloaded`
            : `Getting the ${what.toLowerCase()}…`}
        </span>
      )}
    </ChatBubble>
  );

  // The customer deleted it (WhatsApp Business app numbers): shown like WhatsApp does.
  if (c.deleted === true)
    return (
      <ChatBubble {...common}>
        <span className="flex items-center gap-1.5 text-wa-text-secondary italic">
          <Icon name="blocked" size="xs" />
          This message was deleted
        </span>
      </ChatBubble>
    );
  const edited =
    c.edited === true ? <span className="ml-1.5 text-[11px] text-wa-text-secondary">Edited</span> : null;

  switch (m.type) {
    case "text":
      return (
        <ChatBubble
          {...common}
          isGroupChat={!!memberName}
          sender={first ? (memberName ?? undefined) : undefined}
          senderColor={memberName ? memberColour(m.sender.id ?? memberName) : undefined}
          reactions={m.reactions.length ? m.reactions.map((r) => ({ emoji: r.emoji })) : undefined}
        >
          {quote}
          <MessageText text={str(c.text) ?? ""} />
          {edited}
        </ChatBubble>
      );
    case "image": {
      if (!ready) return pendingMedia("Photo");
      // What the AI agent saw in it: shown under the photo so the team knows what it answered.
      const saw = str(c.description);
      const bubble = (
        <ImageBubble
          {...common}
          // The chat shows a small preview; clicking opens the full photo.
          src={`${ready}?preview=1`}
          alt={caption ?? "Photo"}
          caption={caption}
          quote={quote}
          onMediaClick={() => window.open(ready, "_blank", "noopener")}
        />
      );
      if (!saw) return bubble;
      return (
        <span className="flex flex-col items-end gap-0.5">
          {bubble}
          <span className="flex max-w-72 items-start gap-1.5 self-stretch rounded-md bg-muted/60 px-2 py-1.5 text-[13px] text-muted-foreground">
            <Icon name="image" size="xs" className="mt-0.5 shrink-0" />
            <span className="whitespace-pre-wrap">{saw}</span>
          </span>
        </span>
      );
    }
    case "sticker":
      return ready ? <StickerBubble {...common} src={ready} alt="Sticker" /> : pendingMedia("Sticker");
    case "video":
      return ready ? (
        <VideoBubble
          {...common}
          src={ready}
          // A still frame until play (when one could be made; otherwise the full photo endpoint
          // returns the video itself, which a poster can't show, so only pass it when known).
          poster={file?.hasPreview ? `${ready}?preview=1` : undefined}
          caption={caption}
          quote={quote}
        />
      ) : (
        pendingMedia("Video")
      );
    case "audio":
      if (!ready) return pendingMedia(c.voice === false ? "Audio file" : "Voice message");
      // A recorded voice note (WhatsApp says voice: true, or one recorded in Relay); otherwise an audio file.
      if (c.voice === false)
        return (
          <ChatBubble {...common}>
            {quote}
            <span className="flex flex-col gap-1.5">
              <span className="flex items-center gap-1.5 text-sm">
                <Icon name="file" size="sm" />
                <span className="truncate">{str(media?.fileName) ?? file?.fileName ?? "Audio file"}</span>
              </span>
              {/* biome-ignore lint/a11y/useMediaCaption: customers' audio files have no captions */}
              <audio controls preload="metadata" src={ready} className="h-9 w-64 max-w-full" />
            </span>
          </ChatBubble>
        );
      {
        // Turned into text for the AI agent: shown under the player so the team can read it too.
        const said = str(c.transcript);
        const secs = typeof c.transcriptSeconds === "number" ? c.transcriptSeconds : null;
        return (
          <span className="flex flex-col items-end gap-0.5">
            <VoiceMessageBubble
              {...common}
              audioSrc={ready}
              duration={
                secs === null ? "0:00" : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`
              }
              quote={quote}
            />
            {said ? (
              <span className="flex max-w-72 items-start gap-1.5 self-stretch rounded-md bg-muted/60 px-2 py-1.5 text-[13px] text-muted-foreground">
                <Icon name="mic" size="xs" className="mt-0.5 shrink-0" />
                <span className="whitespace-pre-wrap">{said}</span>
              </span>
            ) : null}
            {m.direction === "outbound" && m.status === "played" ? (
              <span className="flex items-center gap-1 px-1 text-[11px] text-sky-600 dark:text-sky-400">
                <Icon name="mic" size="xs" />
                Played
              </span>
            ) : null}
          </span>
        );
      }
    case "document": {
      if (c.notStored === true) return pendingMedia("Document");
      const name = str(media?.fileName) ?? file?.fileName ?? "Document";
      return (
        <FileAttachmentBubble
          {...common}
          fileName={name}
          fileSize={fileSize(file?.sizeBytes) || undefined}
          fileType={name.includes(".") ? name.split(".").pop() : undefined}
          caption={caption}
          quote={quote}
          downloadUrl={ready}
          downloadStatus={ready ? "idle" : "downloading"}
        />
      );
    }
    case "location":
      return (
        <LocationBubble
          {...common}
          quote={quote}
          name={str(c.name) ?? undefined}
          address={str(c.address) ?? undefined}
          latitude={Number(c.latitude) || 0}
          longitude={Number(c.longitude) || 0}
          mapsUrl={str(c.url) ?? undefined}
        />
      );
    case "contacts": {
      const people =
        (c.contacts as { name?: { formatted_name?: string }; phones?: { phone?: string }[] }[] | undefined) ??
        [];
      return (
        <ContactBubble
          {...common}
          quote={quote}
          contacts={people.map((p) => ({
            name: p.name?.formatted_name ?? "Contact",
            phones: (p.phones ?? []).map((x) => x.phone ?? "").filter(Boolean),
          }))}
        />
      );
    }
    case "template": {
      const h = c.header as { kind?: string; text?: string; attachmentId?: string | null } | null | undefined;
      const buttons =
        (c.buttons as { kind?: string; text?: string; url?: string; phone?: string }[] | undefined) ?? [];
      return (
        <TemplateBubble
          {...common}
          label={
            c.test
              ? `Test${str(c.broadcastName) ? ` · ${str(c.broadcastName)}` : ""}`
              : str(c.broadcastName)
                ? `Broadcast · ${str(c.broadcastName)}`
                : undefined
          }
          header={
            !h
              ? undefined
              : h.kind === "text"
                ? { type: "text", text: h.text }
                : h.kind === "image"
                  ? {
                      type: "image",
                      imageUrl: h.attachmentId ? `/api/attachments/${h.attachmentId}` : undefined,
                    }
                  : h.kind === "video"
                    ? { type: "video" }
                    : { type: "document", documentName: "Document" }
          }
          body={str(c.body) ?? ""}
          footer={str(c.footer) ?? undefined}
          buttons={buttons.map(
            (b): TemplateButton =>
              b.kind === "link"
                ? { type: "url", label: b.text ?? "", url: b.url }
                : b.kind === "call"
                  ? { type: "phone_number", label: b.text ?? "", phone_number: b.phone }
                  : b.kind === "copy"
                    ? { type: "copy_code", label: b.text ?? "Copy code" }
                    : { type: "quick_reply", label: b.text ?? "" },
          )}
        />
      );
    }
    case "interactive":
      if (c.kind === "cta_url") {
        // A link button from an automation: the button shows the page it opens (not our tracked link).
        const h = c.header as { kind?: string; attachmentId?: string | null } | null | undefined;
        const button = (c.button as { text?: string; url?: string } | undefined) ?? {};
        return (
          <TemplateBubble
            {...common}
            label={m.senderType === "bot" ? "Automation" : undefined}
            header={
              !h
                ? undefined
                : h.kind === "image"
                  ? {
                      type: "image",
                      imageUrl: h.attachmentId ? `/api/attachments/${h.attachmentId}` : undefined,
                    }
                  : h.kind === "video"
                    ? { type: "video" }
                    : { type: "document", documentName: "Document" }
            }
            body={str(c.body) ?? ""}
            footer={str(c.footer) ?? undefined}
            buttons={[{ type: "url", label: button.text ?? "Open", url: str(c.linkUrl) ?? button.url }]}
          />
        );
      }
      if (c.kind === "call_permission_request")
        return (
          <TemplateBubble
            {...common}
            body={str(c.body) ?? ""}
            buttons={[{ type: "call_permission", bizName: branchName || "this business" }]}
          />
        );
      if (c.kind === "location_request")
        return (
          <TemplateBubble
            {...common}
            label={m.senderType === "bot" ? "Automation" : undefined}
            body={str(c.body) ?? ""}
            buttons={[{ type: "quick_reply", label: "📍 Send location" }]}
          />
        );
      if (c.kind === "carousel") {
        // Catalogue items the AI agent showed: swipeable cards with their main photo and buttons.
        const cards =
          (c.cards as { mediaId?: string; body?: string; buttons?: { title: string }[] }[] | undefined) ?? [];
        return (
          <ChatBubble {...common}>
            <span className="mb-2 block whitespace-pre-wrap">{str(c.body)}</span>
            <CarouselCards cards={cards} />
          </ChatBubble>
        );
      }
      if (c.kind === "buttons" || c.kind === "list") {
        // A question we sent: reply buttons, or a list behind one button (or a catalogue item's card,
        // with its main photo on top).
        const options = (c.options as { id: string; title: string }[] | undefined) ?? [];
        const h = c.header as { kind?: string; attachmentId?: string | null } | null | undefined;
        return (
          <TemplateBubble
            {...common}
            label={m.senderType === "bot" ? "Automation" : undefined}
            header={
              h?.attachmentId
                ? h.kind === "video"
                  ? { type: "video" }
                  : { type: "image", imageUrl: `/api/attachments/${h.attachmentId}` }
                : undefined
            }
            body={str(c.body) ?? ""}
            footer={
              c.kind === "list" ? options.map((o) => o.title).join(" · ") : (str(c.footer) ?? undefined)
            }
            buttons={
              c.kind === "list"
                ? [{ type: "quick_reply", label: `☰ ${str(c.buttonText) ?? "Choose"}` }]
                : options.map((o): TemplateButton => ({ type: "quick_reply", label: o.title }))
            }
          />
        );
      }
      return (
        <ChatBubble
          {...common}
          isGroupChat={!!memberName}
          sender={first ? (memberName ?? undefined) : undefined}
        >
          {quote}
          <span className="mr-1.5 text-xs text-wa-text-secondary">Tapped</span>
          {str(c.title) ?? str(c.text) ?? str(c.name) ?? "a reply"}
        </ChatBubble>
      );
    case "button":
      return (
        <ChatBubble
          {...common}
          isGroupChat={!!memberName}
          sender={first ? (memberName ?? undefined) : undefined}
        >
          {quote}
          <span className="mr-1.5 text-xs text-wa-text-secondary">Tapped</span>
          {str(c.title) ?? str(c.text) ?? str(c.name) ?? "a reply"}
        </ChatBubble>
      );
    case "order":
      return (
        <ChatBubble {...common}>
          <span className="flex items-center gap-2">
            <Icon name="tag" size="sm" />
            Order · {((c.items as unknown[]) ?? []).length} items
          </span>
        </ChatBubble>
      );
    default: {
      const what = unsupportedName(str(c.reason), m);
      return (
        <UnsupportedMessageBubble
          {...common}
          title={what ? `They sent ${what}` : "This message can't be shown here yet"}
          description={
            what === "a message to your WhatsApp Business app"
              ? "It's on the phone that runs the WhatsApp Business app. Replies from Relay still reach them."
              : "WhatsApp doesn't share this kind of message with business apps yet. Open WhatsApp on the phone to see it."
          }
        />
      );
    }
  }
}

const quickReactions = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

/** The smiley next to a message: six quick reactions; our current one is marked, and picking it again removes it. */
function ReactButton({ message: m, onReact }: { message: Msg; onReact: (m: Msg, emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  const mine = m.reactions.find((r) => r.mine)?.emoji ?? null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={mine ? `Change your reaction (${mine})` : "React to this message"}
          className={cn(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity outline-none group-hover/row:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
            open && "opacity-100",
          )}
        >
          <Icon name="emoji" size="sm" />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="center" className="flex w-auto gap-0.5 rounded-full p-1">
        {quickReactions.map((e) => (
          <button
            key={e}
            type="button"
            aria-label={e === mine ? `Remove your ${e} reaction` : `React ${e}`}
            aria-pressed={e === mine}
            onClick={() => {
              setOpen(false);
              onReact(m, e === mine ? "" : e);
            }}
            className={cn(
              "inline-flex size-9 items-center justify-center rounded-full text-xl transition-transform outline-none hover:scale-110 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
              e === mine && "bg-primary/15",
            )}
          >
            {e}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** What an unsupported message was, in words, from WhatsApp's unsupported.type (or the error). */
function unsupportedName(reason: string | null, m: Msg): string | null {
  const errors = (m.content.errors as { code?: number }[] | undefined) ?? [];
  if (errors.some((e) => e.code === 131060)) return "a message to your WhatsApp Business app";
  const names: Record<string, string> = {
    poll_creation: "a poll",
    poll_update: "a poll vote",
    gif: "a GIF",
    group_invite: "a group invite",
    pin: "a pinned message",
    keep_in_chat: "a kept message",
    product: "a product",
    hsm: "a template message",
    link_preview: "a link preview",
    list: "a list",
    view_once: "a view-once message",
    event: "an event",
    media_placeholder: "a photo or file from the phone app, from before Relay was connected",
  };
  if (!reason) return null;
  return names[reason] ?? `a ${reason.replaceAll("_", " ")} message`;
}

/** The click-to-WhatsApp ad (or post) the customer came from, shown on their first message. */
function AdReferral({ message: m }: { message: Msg }) {
  const ad = (m.content.context as { adReferral?: Record<string, unknown> } | undefined)?.adReferral;
  if (!ad || m.direction !== "inbound") return null;
  const headline = str(ad.headline) ?? str(ad.body) ?? "an ad";
  const kind = str(ad.source_type) === "post" ? "a post" : "an ad";
  const url = str(ad.source_url);
  return (
    <span className="mb-1 flex max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
      <Icon name="campaigns" size="xs" />
      <span className="truncate">
        From {kind}: <span className="font-medium text-foreground">{headline}</span>
      </span>
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="shrink-0 underline-offset-2 hover:underline"
        >
          Open
        </a>
      ) : null}
    </span>
  );
}

/** The cards of a carousel we sent, as the customer sees them: photo, text, buttons. */
function CarouselCards({
  cards,
}: {
  cards: { mediaId?: string; body?: string; buttons?: { title: string }[] }[];
}) {
  const branch = useBranch().branch.id;
  return (
    <span className="flex max-w-[20rem] gap-2 overflow-x-auto pb-1 sm:max-w-md">
      {cards.map((card, i) => (
        <span
          key={card.mediaId ?? i}
          className="flex w-40 shrink-0 flex-col overflow-hidden rounded-md border bg-background text-xs"
        >
          {card.mediaId ? (
            // biome-ignore lint/performance/noImgElement: served by our API with auth cookies
            <img
              src={`/api/catalog/media/${card.mediaId}/file?branch=${branch}&preview=1`}
              alt=""
              className="aspect-square w-full bg-muted object-cover"
              loading="lazy"
            />
          ) : null}
          <span className="line-clamp-3 px-2 py-1.5 whitespace-pre-wrap">{card.body}</span>
          {(card.buttons ?? []).map((b) => (
            <span key={b.title} className="border-t px-2 py-1 text-center font-medium text-wa-emerald-600">
              {b.title}
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}
