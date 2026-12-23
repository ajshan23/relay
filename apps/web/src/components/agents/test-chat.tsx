"use client";

import { factsTitle, numbersIn } from "@relay/core/learn";
import { Icon } from "@relay/ui/components/icon";
import { AgentAvatar } from "@relay/ui/components/person";
import { Panel } from "@relay/ui/components/section";
import { Tag } from "@relay/ui/components/tag";
import { TextArea } from "@relay/ui/components/text-input";
import { cn } from "@relay/ui/lib/utils";
import { Button } from "@relay/ui/ui/button";
import { useEffect, useRef, useState } from "react";
import { errorText } from "@/lib/api";
import type { TryCard, TryResult } from "./queries";

/*
 * A pretend WhatsApp chat with the agent, used by Try and by a business's first day. Each message runs
 * one real turn (same prompt, tools and knowledge as live chats) but nothing is sent to anyone and no
 * contact changes.
 */

type Line = { id: number } & (
  | { from: "customer"; text: string }
  | {
      from: "agent";
      text: string;
      options?: { id: string; title: string }[];
      cards?: TryCard[];
      action?: "order" | "book" | "none";
      /** The pages, files or notes it looked at. */
      sources?: string[];
    }
  | { from: "event"; text: string }
);

let lineSeq = 0;
/** Gives a chat line its own key. */
const line = <T extends Omit<Line, "id">>(l: T) => ({ ...l, id: ++lineSeq }) as Line;

/**
 * Where an answer came from, in a few words: a page by its own title (without the site's name), or an
 * answer someone taught her. A price or time is only credited to a text that has it.
 */
function sourceNames(answer: string, found: TryResult["knowledge"]): string[] {
  const numbers = [...numbersIn(answer)];
  const right = found.filter((k) => {
    const there = numbersIn(k.text);
    return numbers.every((n) => there.has(n));
  });
  // The note of facts repeats the pages, so a page is the better answer when both have it.
  const best = right.find((k) => k.source !== factsTitle) ?? right[0];
  if (!best) return [];
  if (/[?؟]$/.test(best.source)) return ["what you taught her"];
  return [(best.source.split(/\s+[|–—·]\s+/)[0] ?? best.source).trim()];
}

/** What anyone might ask, when nothing better is known about the business. */
export const commonQuestions = [
  "What are your timings?",
  "How much does it cost?",
  "Can I talk to a person?",
];

export type TestChat = ReturnType<typeof useTestChat>;

/** Sends the chat so far and gives back the agent's answer. */
export type AskAgent = (messages: { from: "customer" | "agent"; text: string }[]) => Promise<TryResult>;

/**
 * A pretend chat with the agent: what was said, sending the next message, starting over. The grey lines
 * between messages explain things to the business; `visitor` is someone trying it from a link, who gets
 * them in a customer's words.
 */
export function useTestChat(
  agent: { name: string; handoffMessage?: string; ask: AskAgent },
  { visitor = false } = {},
) {
  const [lines, setLines] = useState<Line[]>([]);
  const [last, setLast] = useState<TryResult | null>(null);
  const [ended, setEnded] = useState(false);
  const [pending, setPending] = useState(false);
  /** `fresh` starts a new chat with it, as a new customer would. */
  const send = (message: string, { fresh = false } = {}) => {
    const said = message.trim();
    if (!said || pending || (ended && !fresh)) return;
    const next: Line[] = [...(fresh ? [] : lines), line({ from: "customer", text: said })];
    setLines(next);
    if (fresh) setEnded(false);
    const history = next
      .filter((l): l is Exclude<Line, { from: "event" }> => l.from !== "event")
      .map((l) => ({ from: l.from, text: l.text }));
    setPending(true);
    agent
      .ask(history)
      .then((r) => {
        {
          setLast(r);
          const o = r.outcome;
          const add: Line[] = [];
          if (o.kind === "reply") {
            add.push(line({ from: "agent", text: o.text }));
            if (o.gap && !visitor)
              add.push(
                line({
                  from: "event",
                  text: `${agent.name} couldn't answer “${o.gap}”. In a real chat it goes to Improve.`,
                }),
              );
          }
          if (o.kind === "options") add.push(line({ from: "agent", text: o.text, options: o.options }));
          if (o.kind === "confirm") {
            add.push(
              line({
                from: "agent",
                text: o.text,
                options: [
                  { id: "yes", title: "Yes" },
                  { id: "no", title: "No" },
                ],
              }),
            );
            const w = r.wouldSend;
            const what =
              w?.kind === "http" && "url" in w
                ? `${w.method} ${w.url}${w.body !== undefined ? ` with ${JSON.stringify(w.body)}` : ""}`
                : w?.kind === "mcp"
                  ? `the ${w.tool ?? ""} tool with ${JSON.stringify(w.input)}`
                  : "your system";
            add.push(
              line({
                from: "event",
                text: visitor
                  ? "In a real chat, tapping Yes would do it. This is a test, so nothing changes."
                  : w?.kind === "booking"
                    ? `In a real chat, tapping Yes would ${w.text}. Try doesn't make bookings.`
                    : `In a real chat, tapping Yes would call ${what}. Try doesn't send changes.`,
              }),
            );
          }
          if (o.kind === "handoff") {
            if (o.text) add.push(line({ from: "agent", text: o.text }));
            if (agent.handoffMessage) add.push(line({ from: "agent", text: agent.handoffMessage }));
            add.push(
              line({
                from: "event",
                text: visitor
                  ? "In a real chat, a person from the team takes over here."
                  : `${agent.name} would hand this chat to your team: ${o.reason}.`,
              }),
            );
            setEnded(true);
          }
          if (o.kind === "close") {
            if (o.text) add.push(line({ from: "agent", text: o.text }));
            add.push(
              line({
                from: "event",
                text: visitor ? "The chat ends here." : `${agent.name} would close this chat.`,
              }),
            );
            setEnded(true);
          }
          if (o.kind === "items") {
            // What the model sees next turn: what was shown, by name and price.
            const shown = r.cards
              .map((c) => `${c.title}${c.priceText ? ` (${c.priceText})` : ""}`)
              .join("; ");
            add.push(
              line({
                from: "agent",
                text: [o.text, `[Showed: ${shown}]`].filter(Boolean).join("\n"),
                cards: r.cards,
                action: o.action,
              }),
            );
          }
          if (o.kind === "media") {
            const card = r.cards[0];
            if (o.text) add.push(line({ from: "agent", text: o.text }));
            add.push(
              line({
                from: "event",
                text: `${agent.name} would send ${card ? `all ${card.mediaCount} photos and videos of ${card.title}` : "that item's photos and videos"}.`,
              }),
            );
          }
          // Where the answer came from goes under it, once per place.
          const sources = o.kind === "reply" && !o.gap ? sourceNames(o.text, r.knowledge) : [];
          const answer = add.find((l) => l.from === "agent");
          if (answer?.from === "agent" && sources.length) answer.sources = sources;
          if (o.kind === "silent")
            add.push(line({ from: "event", text: `${agent.name} chose not to reply.` }));
          setLines((cur) => [...cur, ...add]);
        }
      })
      .catch((err) => setLines((cur) => [...cur, line({ from: "event", text: errorText(err) })]))
      .finally(() => setPending(false));
  };

  const restart = () => {
    setLines([]);
    setLast(null);
    setEnded(false);
  };

  return { lines, last, ended, pending, send, restart };
}

/** The chat itself. Give it the chat from useTestChat, so the page around it can send messages too. */
export function TestChatPanel({
  agent,
  chat,
  suggestions = commonQuestions,
  intro,
  showSources = false,
  keepSuggesting = false,
  className,
  maxLength = 2000,
}: {
  agent: { name: string };
  chat: TestChat;
  /** Things to tap instead of typing. */
  suggestions?: string[];
  intro?: string;
  /** Say under each answer where it came from. */
  showSources?: boolean;
  /** Keep offering the suggestions nobody has asked yet. */
  keepSuggesting?: boolean;
  className?: string;
  /** Longest message, when it isn't the usual. */
  maxLength?: number;
}) {
  const { lines, ended, pending } = chat;
  const [text, setText] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const send = (message: string) => {
    chat.send(message);
    setText("");
  };

  // Only the chat scrolls, never the page around it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll down whenever a line or "typing…" appears
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" });
  }, [lines.length, pending]);

  const asked = new Set(lines.filter((l) => l.from === "customer").map((l) => l.text));
  const more =
    keepSuggesting && lines.length && !pending && !ended ? suggestions.filter((q) => !asked.has(q)) : [];

  return (
    <Panel padding="none" className={cn("flex h-[min(640px,70vh)] flex-col overflow-hidden", className)}>
      <div className="flex items-center gap-2 border-b px-4 py-2.5">
        <AgentAvatar name={agent.name} size="sm" decorative />
        <span className="text-sm font-medium">{agent.name}</span>
        <Tag size="sm" tone="ai">
          Test chat
        </Tag>
        <Button
          size="xs"
          variant="ghost"
          className="ml-auto"
          onClick={chat.restart}
          disabled={!lines.length || pending}
        >
          Start over
        </Button>
      </div>
      <div ref={list} className="flex-1 overflow-y-auto bg-muted/40 px-4 py-4" aria-live="polite">
        {!lines.length ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <p className="max-w-sm text-sm text-muted-foreground">
              {intro ??
                `Write as a customer would. Answers come from what you taught ${agent.name} and its knowledge.`}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {suggestions.map((e) => (
                <Button
                  key={e}
                  size="sm"
                  variant="outline"
                  className="h-auto min-h-8 max-w-full py-1.5 whitespace-normal"
                  onClick={() => send(e)}
                >
                  {e}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <ol className="flex flex-col gap-2">
            {lines.map((l, i) =>
              l.from === "event" ? (
                <li
                  key={l.id}
                  className="self-center rounded-full bg-background px-3 py-1 text-center text-xs text-muted-foreground"
                >
                  {l.text}
                </li>
              ) : l.from === "customer" ? (
                <li
                  key={l.id}
                  className="max-w-[80%] self-end rounded-lg bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground"
                >
                  {l.text}
                </li>
              ) : (
                <li key={l.id} className="flex max-w-[85%] items-end gap-2 self-start">
                  <AgentAvatar name={agent.name} size="xs" decorative />
                  <div className="flex min-w-0 flex-col gap-1.5">
                    {l.cards?.length ? (
                      <>
                        {l.text.replace(/\n?\[Showed: [^\]]*\]$/, "") ? (
                          <div className="rounded-lg border bg-card px-3 py-2 text-sm whitespace-pre-wrap">
                            {l.text.replace(/\n?\[Showed: [^\]]*\]$/, "")}
                          </div>
                        ) : null}
                        <TryCards
                          cards={l.cards}
                          action={l.action ?? "order"}
                          disabled={ended || pending || i !== lines.length - 1}
                          onTap={(label, card) => send(`${label}: ${card.title}`)}
                        />
                      </>
                    ) : (
                      <div className="rounded-lg border bg-card px-3 py-2 text-sm whitespace-pre-wrap">
                        {l.text}
                      </div>
                    )}
                    {showSources && l.sources?.length ? (
                      <span className="flex items-center gap-1 px-1 text-xs text-muted-foreground">
                        <Icon name="knowledge" size="xs" />
                        <span className="min-w-0 truncate">From {l.sources.join(", ")}</span>
                      </span>
                    ) : null}
                    {l.options ? (
                      <div className="flex flex-wrap gap-1.5">
                        {l.options.map((o) => (
                          <Button
                            key={o.id}
                            size="xs"
                            variant="outline"
                            disabled={ended || pending || i !== lines.length - 1}
                            onClick={() => send(o.title)}
                          >
                            {o.title}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </li>
              ),
            )}
            {pending ? (
              <li className="flex items-center gap-2 self-start text-[13px] text-muted-foreground">
                <AgentAvatar name={agent.name} size="xs" decorative />
                {agent.name} is typing…
              </li>
            ) : null}
          </ol>
        )}
      </div>
      {more.length ? (
        <fieldset className="flex gap-2 overflow-x-auto border-t px-3 py-2" aria-label="More to ask">
          {more.map((q) => (
            <Button key={q} size="xs" variant="outline" className="shrink-0" onClick={() => send(q)}>
              {q}
            </Button>
          ))}
        </fieldset>
      ) : null}
      <form
        className="flex items-end gap-2 border-t p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <TextArea
          aria-label="Message as a customer"
          value={text}
          minRows={1}
          maxRows={5}
          maxLength={maxLength}
          disabled={ended}
          placeholder={ended ? "Chat ended. Start over." : "Write as a customer…"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send(text);
            }
          }}
        />
        <Button type="submit" disabled={!text.trim() || pending || ended}>
          Send
        </Button>
      </form>
    </Panel>
  );
}

/** Item cards as the customer gets them: main photo, name, price, and the buttons. */
function TryCards({
  cards,
  action,
  disabled,
  onTap,
}: {
  cards: TryCard[];
  action: "order" | "book" | "none";
  disabled: boolean;
  onTap: (label: string, card: TryCard) => void;
}) {
  const buttons = ["More details", ...(action === "order" ? ["Order"] : action === "book" ? ["Book"] : [])];
  return (
    <div className="flex max-w-[22rem] gap-2 overflow-x-auto pb-1 sm:max-w-md">
      {cards.map((c) => (
        <div
          key={c.id}
          className="flex w-44 shrink-0 flex-col overflow-hidden rounded-lg border bg-card text-sm"
        >
          {c.photo ? (
            // biome-ignore lint/performance/noImgElement: served by our API or storage, already small
            <img src={c.photo} alt="" className="aspect-square w-full bg-muted object-cover" />
          ) : null}
          <div className="flex flex-1 flex-col gap-0.5 p-2">
            <span className="line-clamp-2 font-medium">{c.title}</span>
            <span className="text-xs text-muted-foreground">{c.priceText ?? "Price on request"}</span>
          </div>
          <div className="flex flex-col border-t">
            {buttons.map((b) => (
              <button
                key={b}
                type="button"
                disabled={disabled}
                onClick={() => onTap(b, c)}
                className="border-b px-2 py-1.5 text-xs font-medium text-primary last:border-0 hover:bg-accent disabled:opacity-50"
              >
                {b}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
