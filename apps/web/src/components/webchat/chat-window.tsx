"use client";

import { textOn, type WebchatMessage, type WebchatOption, webchatLimits } from "@relay/core/webchat";
import { Field } from "@relay/ui/components/field";
import { Icon } from "@relay/ui/components/icon";
import { AgentAvatar, Person } from "@relay/ui/components/person";
import { TextArea, TextInput } from "@relay/ui/components/text-input";
import { cn } from "@relay/ui/lib/utils";
import { Bubble, BubbleContent } from "@relay/ui/ui/bubble";
import { Button } from "@relay/ui/ui/button";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@relay/ui/ui/message";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MessageText } from "@/components/ui/whatsapp/message-text";
import type { Detail, Outgoing } from "./use-visitor-chat";

/*
 * The chat window a visitor sees, drawn from what it's given: the live one (visitor-chat.tsx) and the
 * preview in Settings are the same window.
 */

export type ChatLook = {
  name: string;
  logo: string | null;
  agent: string | null;
  colour: string;
  greeting: string;
  note: string;
  questions: string[];
  ask: Record<Detail, "no" | "optional" | "required"> | null;
};
type Say = (what: {
  text?: string;
  file?: File;
  tap?: { messageId: string; optionId: string };
  about?: Partial<Record<Detail, string>>;
}) => void;

const details: { key: Detail; label: string; type: string; autoComplete: string; hint?: string }[] = [
  { key: "name", label: "Your name", type: "text", autoComplete: "name" },
  { key: "email", label: "Email", type: "email", autoComplete: "email" },
  {
    key: "phone",
    label: "Phone, with country code",
    type: "tel",
    autoComplete: "tel",
    hint: "+971 50 123 4567",
  },
];

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayOf = (at: string) => new Date(at).toDateString();
function dayLabel(at: string) {
  const d = new Date(at);
  if (d.toDateString() === new Date().toDateString()) return "Today";
  if (d.toDateString() === new Date(Date.now() - 86_400_000).toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function ChatWindow({
  look,
  messages,
  outgoing = [],
  typing = false,
  seenId = null,
  problem = null,
  earlier = null,
  onSend,
  onRetry,
  onClose,
  focused = false,
  className,
}: {
  look: ChatLook;
  messages: WebchatMessage[];
  outgoing?: Outgoing[];
  typing?: boolean;
  seenId?: string | null;
  problem?: { field: Detail; text: string } | null;
  earlier?: { load: () => void; loading: boolean } | null;
  onSend: Say;
  onRetry?: (clientId: string) => void;
  /** Given in a frame on a website. */
  onClose?: () => void;
  /** The window just opened: put the cursor in the message box. */
  focused?: boolean;
  className?: string;
}) {
  const [text, setText] = useState("");
  const [about, setAbout] = useState<Partial<Record<Detail, string>>>({});
  const [missing, setMissing] = useState<Detail | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const [tooBig, setTooBig] = useState(false);

  const empty = !messages.length && !outgoing.length;
  const asks = look.ask && empty ? details.filter((d) => look.ask?.[d.key] !== "no") : [];
  // Sent back by the server with something to put right: their words are still here.
  const lastSaid = useRef("");
  useEffect(() => {
    if (!problem) return;
    setText((now) => now || lastSaid.current);
    form.current?.querySelector<HTMLInputElement>(`[name=${problem.field}]`)?.focus();
  }, [problem]);

  function say(what: { text?: string; file?: File }) {
    const lacks = asks.find((d) => look.ask?.[d.key] === "required" && !about[d.key]?.trim());
    if (lacks) {
      setMissing(lacks.key);
      if (what.text) setText(what.text);
      form.current?.querySelector<HTMLInputElement>(`[name=${lacks.key}]`)?.focus();
      return;
    }
    setMissing(null);
    lastSaid.current = what.text ?? "";
    onSend({ ...what, ...(asks.length ? { about } : {}) });
    setText("");
  }
  function submit() {
    const said = text.trim();
    if (said) say({ text: said });
  }
  function attach(file: File | undefined) {
    if (!file) return;
    if (file.size > webchatLimits.fileBytes) return setTooBig(true);
    setTooBig(false);
    say({ file });
  }

  // The newest message stays in view, unless they've scrolled up to read.
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const count = messages.length + outgoing.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are what makes the list longer
  useLayoutEffect(() => {
    if (atEnd.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [count, typing, focused]);
  // Older messages go in above: what they were reading stays where it was.
  const first = messages[0]?.id;
  const height = useRef({ first, was: 0 });
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (height.current.first !== first && height.current.first && !atEnd.current)
      el.scrollTop += el.scrollHeight - height.current.was;
    height.current = { first, was: el.scrollHeight };
  });
  useEffect(() => {
    // Not on phones: the keyboard would cover the greeting.
    if (focused && window.matchMedia("(pointer: fine)").matches) box.current?.focus({ preventScroll: true });
  }, [focused]);

  // A question's choices can be tapped until they've answered; an item's buttons always.
  const answeredAt = messages.findLastIndex((m) => m.from === "visitor");
  const lastMine = messages[answeredAt]?.id;
  const waiting = outgoing.some((o) => o.state !== "failed");

  const colours = {
    "--primary": look.colour,
    "--primary-foreground": textOn(look.colour),
    "--ring": look.colour,
  } as CSSProperties;

  return (
    <section
      aria-label={`Chat with ${look.name}`}
      style={colours}
      className={cn("flex h-full min-h-0 flex-col bg-background text-foreground", className)}
    >
      <header className="flex items-center gap-3 bg-primary px-4 py-3 text-primary-foreground">
        {look.logo ? (
          // biome-ignore lint/performance/noImgElement: a small logo from our storage
          <img src={look.logo} alt="" className="size-9 shrink-0 rounded-full bg-white object-cover" />
        ) : (
          <Person name={look.name} size="lg" decorative className="size-9 shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[15px] leading-tight font-semibold">{look.name}</h1>
          {look.note ? <p className="truncate text-[13px] opacity-85">{look.note}</p> : null}
        </div>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the chat"
            className="-mr-1 inline-flex size-9 items-center justify-center rounded-full outline-none hover:bg-current/10 focus-visible:ring-2 focus-visible:ring-current"
          >
            <Icon name="close" />
          </button>
        ) : null}
      </header>

      <div
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
        className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
      >
        <div className="flex min-h-full flex-col justify-end gap-3">
          {earlier ? (
            <Button
              size="sm"
              variant="ghost"
              className="self-center text-muted-foreground"
              onClick={earlier.load}
              disabled={earlier.loading}
            >
              {earlier.loading ? "Loading…" : "Earlier messages"}
            </Button>
          ) : look.greeting ? (
            <Theirs who={look.agent ? { agent: look.agent } : null}>
              <Bubble variant="muted">
                <BubbleContent>
                  <MessageText text={look.greeting} />
                </BubbleContent>
              </Bubble>
            </Theirs>
          ) : null}

          {empty && look.questions.length ? (
            <div className="flex flex-wrap gap-2 pt-1">
              {look.questions.map((q) => (
                <Choice key={q} onClick={() => say({ text: q })}>
                  {q}
                </Choice>
              ))}
            </div>
          ) : null}

          <div className="flex flex-col gap-3" role="log" aria-live="polite" aria-label="Messages">
            {messages.map((m, i) => {
              const before = messages[i - 1];
              const day = !before || dayOf(before.at) !== dayOf(m.at) ? dayLabel(m.at) : null;
              const same = !day && before?.from === m.from && before.agent === m.agent;
              return (
                <div key={m.clientId ?? m.id} className={cn("flex flex-col gap-3", same && "-mt-2")}>
                  {day && !(i === 0 && day === "Today") ? (
                    <p className="py-1 text-center text-xs text-muted-foreground">{day}</p>
                  ) : null}
                  {m.from === "visitor" ? (
                    <Mine note={m.id === lastMine && m.id === seenId ? "Seen" : null}>
                      <Content message={m} />
                    </Mine>
                  ) : (
                    <Theirs
                      who={same ? null : m.agent ? { agent: m.agent } : { person: look.name }}
                      time={messages[i + 1]?.from === "business" ? null : m.at}
                    >
                      <Content
                        message={m}
                        onTap={(o) => onSend({ text: o.title, tap: { messageId: m.id, optionId: o.id } })}
                        answered={waiting || i < answeredAt}
                      />
                    </Theirs>
                  )}
                </div>
              );
            })}
            {outgoing.map((o) => (
              <Mine
                key={o.clientId}
                note={
                  o.state === "failed" ? (
                    <span
                      className="flex flex-wrap items-center justify-end gap-x-2 text-destructive"
                      role="alert"
                    >
                      {o.problem}
                      <button
                        type="button"
                        className="font-semibold underline underline-offset-2"
                        onClick={() => onRetry?.(o.clientId)}
                      >
                        Try again
                      </button>
                    </span>
                  ) : o.state === "sending" ? (
                    "Sending…"
                  ) : null
                }
              >
                <Bubble align="end" className={cn(o.state === "sending" && "opacity-70")}>
                  <BubbleContent>
                    {o.file ? (
                      <span className="flex items-center gap-2">
                        <Icon name={o.file.type.startsWith("image/") ? "image" : "file"} size="sm" />
                        <span className="min-w-0 truncate">{o.file.name}</span>
                      </span>
                    ) : (
                      <span className="whitespace-pre-wrap">{o.text}</span>
                    )}
                  </BubbleContent>
                </Bubble>
              </Mine>
            ))}
          </div>
          {typing ? (
            <output className="flex w-fit items-center gap-1 rounded-xl bg-muted px-3.5 py-3">
              <span className="sr-only">Typing…</span>
              {[0, 150, 300].map((d) => (
                <span
                  key={d}
                  className="size-1.5 animate-bounce rounded-full bg-muted-foreground/70 motion-reduce:animate-none"
                  style={{ animationDelay: `${d}ms` }}
                />
              ))}
            </output>
          ) : null}
        </div>
      </div>

      {asks.length ? (
        <div ref={form} className="flex flex-col gap-3 border-t px-4 pt-3 pb-1">
          {asks.map((d) => (
            <Field
              key={d.key}
              label={d.label}
              optional={look.ask?.[d.key] === "optional"}
              error={
                problem?.field === d.key
                  ? problem.text
                  : missing === d.key && !about[d.key]?.trim()
                    ? "Please fill this in first."
                    : undefined
              }
            >
              <TextInput
                name={d.key}
                type={d.type}
                autoComplete={d.autoComplete}
                placeholder={d.hint}
                value={about[d.key] ?? ""}
                onChange={(e) => setAbout((now) => ({ ...now, [d.key]: e.target.value }))}
                className="text-base sm:text-sm"
              />
            </Field>
          ))}
        </div>
      ) : null}
      {tooBig ? (
        <p role="alert" className="px-4 pt-2 text-[13px] text-destructive">
          Files can be up to 10 MB.
        </p>
      ) : null}
      <form
        className={cn("flex items-end gap-1.5 p-3", !asks.length && "border-t")}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={picker}
          type="file"
          hidden
          accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
          onChange={(e) => {
            attach(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Send a photo or PDF"
          className="shrink-0 text-muted-foreground"
          onClick={() => picker.current?.click()}
        >
          <Icon name="attach" />
        </Button>
        <TextArea
          ref={box}
          aria-label="Your message"
          placeholder="Write a message…"
          value={text}
          minRows={1}
          maxRows={5}
          maxLength={webchatLimits.messageChars}
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
          // 16 px on phones, or iPhones zoom in on it.
          className="text-base sm:text-sm"
        />
        <Button type="submit" size="icon" aria-label="Send" disabled={!text.trim()} className="shrink-0">
          <Icon name="send" />
        </Button>
      </form>
    </section>
  );
}

function Mine({ note, children }: { note: ReactNode; children: ReactNode }) {
  return (
    <Message align="end">
      <MessageContent className="gap-1">
        {children}
        {note ? <MessageFooter className="px-1 font-normal">{note}</MessageFooter> : null}
      </MessageContent>
    </Message>
  );
}

function Theirs({
  who,
  time,
  children,
}: {
  who: { agent: string } | { person: string } | null;
  time?: string | null;
  children: ReactNode;
}) {
  return (
    <Message>
      <MessageContent className="gap-1">
        {who ? (
          <MessageHeader className="gap-1.5 px-1">
            {"agent" in who ? (
              <>
                <AgentAvatar name={who.agent} size="xs" decorative plain />
                {who.agent}
                <span className="font-normal">AI assistant</span>
              </>
            ) : (
              who.person
            )}
          </MessageHeader>
        ) : null}
        {children}
        {time ? (
          <MessageFooter className="px-1 font-normal tabular-nums">
            {clock.format(new Date(time))}
          </MessageFooter>
        ) : null}
      </MessageContent>
    </Message>
  );
}

function Choice({ className, ...props }: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={cn(
        "min-h-9 max-w-full rounded-full border border-primary/40 bg-background px-3.5 py-1.5 text-left text-sm font-medium outline-none transition-colors hover:border-primary hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-ring disabled:border-border disabled:text-muted-foreground disabled:hover:bg-background",
        className,
      )}
      {...props}
    />
  );
}

/** Whatever a message holds: words, a file, a link, cards and choices, in that order. */
function Content({
  message: m,
  onTap,
  answered = false,
}: {
  message: WebchatMessage;
  onTap?: (o: WebchatOption) => void;
  answered?: boolean;
}) {
  const mine = m.from === "visitor";
  const [failed, setFailed] = useState(false);
  const f = m.file;
  return (
    <>
      {f?.kind === "image" && f.url && !failed ? (
        <Bubble align={mine ? "end" : "start"} variant="ghost">
          <a
            href={f.url}
            target="_blank"
            rel="noopener noreferrer"
            className="block outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* biome-ignore lint/performance/noImgElement: a file from our storage, already small */}
            <img
              src={f.preview ?? f.url}
              alt={m.text ?? "Photo"}
              onError={() => setFailed(true)}
              width={f.width ?? undefined}
              height={f.height ?? undefined}
              className="max-h-64 w-auto max-w-full rounded-xl border object-contain"
            />
          </a>
        </Bubble>
      ) : f?.kind === "video" && f.url ? (
        <Bubble align={mine ? "end" : "start"} variant="ghost">
          {/* biome-ignore lint/a11y/useMediaCaption: sent by the team, there are no captions to show */}
          <video src={f.url} controls preload="metadata" className="max-h-64 max-w-full rounded-xl" />
        </Bubble>
      ) : f?.kind === "audio" && f.url ? (
        // biome-ignore lint/a11y/useMediaCaption: a recording from the team, there are no captions to show
        <audio src={f.url} controls preload="metadata" className="w-64 max-w-full" />
      ) : f ? (
        <Bubble align={mine ? "end" : "start"} variant={mine ? "default" : "muted"}>
          <BubbleContent asChild={!!f.url}>
            {f.url ? (
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2">
                <FileLine name={f.name} />
              </a>
            ) : (
              <span className="flex items-center gap-2">
                <FileLine name={f.name} />
              </span>
            )}
          </BubbleContent>
        </Bubble>
      ) : null}
      {m.text ? (
        <Bubble align={mine ? "end" : "start"} variant={mine ? "default" : "muted"}>
          <BubbleContent className={cn(mine && "[&_a]:text-current [&_a]:underline")}>
            <MessageText text={m.text} />
          </BubbleContent>
        </Bubble>
      ) : null}
      {m.link ? (
        <Button asChild variant="outline" size="sm" className="self-start">
          <a href={m.link.url} target="_blank" rel="noopener noreferrer">
            {m.link.title}
            <Icon name="external" size="sm" />
          </a>
        </Button>
      ) : null}
      {m.cards?.length ? (
        <ul className="scroll-thin -mx-1 flex max-w-full snap-x gap-2 overflow-x-auto px-1 pb-1">
          {m.cards.map((card, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the cards of a sent message never change
              key={i}
              className="flex w-44 shrink-0 snap-start flex-col overflow-hidden rounded-xl border bg-card text-sm"
            >
              {card.photo ? (
                // biome-ignore lint/performance/noImgElement: a small preview from our storage
                <img src={card.photo} alt="" className="aspect-square w-full bg-muted object-cover" />
              ) : null}
              <p className="flex-1 p-2.5 whitespace-pre-wrap">
                <MessageText text={card.text} />
              </p>
              {card.options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  disabled={!onTap}
                  onClick={() => onTap?.(o)}
                  className="border-t px-2.5 py-2 text-[13px] font-medium outline-none hover:bg-primary/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:text-muted-foreground disabled:hover:bg-transparent"
                >
                  {o.title}
                </button>
              ))}
            </li>
          ))}
        </ul>
      ) : null}
      {m.options?.length ? (
        <div className="flex max-w-full flex-wrap gap-2 pt-0.5">
          {m.options.map((o) => (
            <Choice key={o.id} disabled={!onTap || answered} onClick={() => onTap?.(o)}>
              {o.title}
              {o.description ? (
                <span className="block text-xs font-normal text-muted-foreground">{o.description}</span>
              ) : null}
            </Choice>
          ))}
        </div>
      ) : null}
    </>
  );
}

const FileLine = ({ name }: { name: string }) => (
  <>
    <Icon name="file" size="sm" className="shrink-0" />
    <span className="min-w-0 truncate underline underline-offset-2">{name}</span>
  </>
);
