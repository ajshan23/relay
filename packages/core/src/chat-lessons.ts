import { z } from "zod";
import { numbersIn, plainDigits } from "./learn";

/*
 * Learning from a business's own chats: which questions customers ask most and what the team answers.
 *
 * Code finds, counts and checks; the AI only puts the same questions together and words the answer.
 *   chats → exchanges (a question and the person's reply) → personal details taken out → groups of
 *   similar questions, counted in different chats → the usual answer, in the team's words → the owner
 *   keeps, changes or skips each one.
 * No Node-only code: the web app uses the limits and types.
 */

export const lessonLimits = {
  /** How far back. */
  days: 180,
  /** The newest chats looked at. */
  chats: 3_000,
  /** Exchanges compared with each other. */
  exchanges: 4_000,
  /** Asked in fewer different chats than this, it isn't a pattern (and could point at one person). */
  minChats: 3,
  /** Chats with a person's reply needed before it's worth trying. */
  worthTrying: 20,
  /** Suggestions shown at the end. */
  lessons: 20,
  runsPerDay: 3,
} as const;

export type ChatLessonLine = {
  from: "customer" | "team" | "other";
  text: string;
  at: Date;
};

/** One thing a customer asked and what a person from the team answered. */
export type Exchange = {
  chatId: string;
  question: string;
  answer: string;
  at: Date;
};

/* ------------------------------------------------------------------ chats → exchanges */

/** Words that open or close a chat and ask nothing, in the languages our customers write in. */
const smallWords =
  "hi+|hey+|hello+|helo|hai|dear|sir|madam|mam|maam|bro|good (morning|afternoon|evening|night|day)|gm|thanks?( you)?( so much| a lot)?|thank u|thx|ty|ok(ay)?|k|sure|yes|no|yeah|yep|nope|please|plz|pls|great|nice|perfect|done|noted|welcome|bye|see you|salam|salaam|assalam[ou]? ?alaikum|as-?salamu alaikum|wa ?alaikum ?(as)?salam|namaste|namaskaram|hallo|السلام عليكم( ورحمة الله( وبركاته)?)?|وعليكم السلام|مرحبا|اهلا|أهلا|هلا|صباح الخير|مساء الخير|شكرا|شكراً|تمام|نعم|لا|नमस्ते|धन्यवाद|ठीक है|നമസ്കാരം|നന്ദി|ശരി";
const smallTalk = new RegExp(`^(?:${smallWords})(?:[\\s,.!]+(?:${smallWords}))*$`, "i");

const words = (s: string) => s.split(/\s+/).filter(Boolean);
const HOUR = 3_600_000;

/** What a message asks, piece by piece: "Hi! Where are you? and cleaning price" → two questions. */
export function questionsIn(text: string): string[] {
  const pieces = text
    .slice(0, 2_000)
    .replace(/https?:\/\/\S+/g, " ")
    .split(/[?؟।\n]+|(?<=[^\d\s])[.!]+(?=\s|$)/)
    .map((p) =>
      p
        .replace(/^[\s,.!:;-]+|[\s,.!:;-]+$/g, "")
        .replace(/^(hi+|hey|hello|hai|dear|good (morning|afternoon|evening)|salam)[\s,!.]+(?=\S)/i, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((p) => p && !smallTalk.test(p) && words(p).length >= 2 && (p.match(/\p{L}/gu) ?? []).length >= 5);
  return [...new Set(pieces)].slice(0, 3).map((p) => p.slice(0, 240));
}

/**
 * The questions a person answered in one chat, oldest first. A reply counts when it's the next thing
 * said, by a person, within a day; what an automation, a broadcast or the AI agent said teaches nothing.
 */
export function exchangesIn(chatId: string, lines: ChatLessonLine[]): Exchange[] {
  const out: Exchange[] = [];
  let asked: string[] = [];
  let askedAt = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as ChatLessonLine;
    if (line.from === "customer") {
      // A new subject after half an hour of nothing starts afresh.
      if (line.at.getTime() - askedAt > HOUR / 2) asked = [];
      asked.push(line.text);
      askedAt = line.at.getTime();
      continue;
    }
    if (line.from === "other" || !asked.length || line.at.getTime() - askedAt > 24 * HOUR) {
      asked = [];
      continue;
    }
    // Everything the person wrote before the customer spoke again is the answer.
    const said = [line.text];
    while (lines[i + 1]?.from === "team" && said.length < 4) said.push((lines[++i] as ChatLessonLine).text);
    const answer = said
      .join("\n")
      .replace(/[ \t]+/g, " ")
      .trim();
    if (teaches(answer))
      for (const question of questionsIn(asked.join("\n")))
        out.push({ chatId, question, answer: answer.slice(0, 700), at: line.at });
    asked = [];
  }
  return out;
}

/** Sent this soon after the customer wrote, by nobody's hand: two people can't read and type that fast. */
const AT_ONCE_MS = 5_000;

/**
 * The chats without what the WhatsApp Business app sends by itself (greetings, "we're away" messages).
 * Those look exactly like something the team typed and would be taken for the answer to every question.
 * A text counts as automatic when it went to at least three customers, nearly always within seconds.
 */
export function withoutAutomatic<C extends { chatId: string; lines: ChatLessonLine[] }>(chats: C[]): C[] {
  const sent = new Map<string, { chats: Set<string>; all: number; atOnce: number }>();
  const key = (t: string) => t.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 200);
  for (const { chatId, lines } of chats)
    for (const [i, l] of lines.entries()) {
      if (l.from !== "team") continue;
      const before = lines[i - 1];
      const at = sent.get(key(l.text)) ?? { chats: new Set(), all: 0, atOnce: 0 };
      at.chats.add(chatId);
      at.all++;
      if (before?.from === "customer" && l.at.getTime() - before.at.getTime() <= AT_ONCE_MS) at.atOnce++;
      sent.set(key(l.text), at);
    }
  const automatic = (t: string) => {
    const s = sent.get(key(t));
    return !!s && s.chats.size >= lessonLimits.minChats && s.atOnce / s.all >= 0.7;
  };
  return chats.map((c) => ({ ...c, lines: c.lines.filter((l) => l.from !== "team" || !automatic(l.text)) }));
}

/** "ok" and "one moment" answer nothing; three words, a number or a link might. */
const teaches = (answer: string) =>
  !smallTalk.test(answer.replace(/[.!\s]+$/, "")) &&
  (words(answer).length >= 3 || /\d|https?:\/\//.test(answer));

/* ------------------------------------------------------------------ personal details */

/** Eight digits or more on one line, however they're spaced: phone, account, card and ID numbers. */
const PHONE = /(?<![\w.,/-])\+?\(?\d(?:[ \u00a0().-]{0,2}\d){7,18}(?!\w)/g;
/** "10.00-22.00" is eight digits too. */
const HOURS = /^\d{1,2}\.\d{2} ?- ?\d{1,2}\.\d{2}$/;
const LINK = /\b(?:https?:\/\/|www\.|wa\.me\/)\S+/gi;
/** Every part has a longest length, so no message can make these slow. */
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}/g;
const digits = (s: string) => s.replace(/\D/g, "");
/** The end of a number, so "+971 4 123 4567" and "04 123 4567" are the same one. */
const tail = (s: string) => digits(s).slice(-8);

export type Known = {
  /** Phone numbers (their last 8 digits) and email addresses that are the business's own. */
  phones: Set<string>;
  emails: Set<string>;
  /** Links the team sends to everyone (the map, the price list), not one customer's invoice. */
  links: Set<string>;
};
const linkKey = (s: string) => s.toLowerCase().replace(/[).,!?\]]+$/, "");

/**
 * The business's own numbers, addresses and links: the ones it told us, and any that people from the team sent
 * to at least three different customers. Everything else of that shape belongs to somebody.
 */
export function ownDetails(chats: { chatId: string; lines: ChatLessonLine[] }[], given: string[]): Known {
  const known: Known = {
    phones: new Set(given.map(tail).filter((p) => p.length >= 7)),
    emails: new Set(given.filter((g) => g.includes("@")).map((g) => g.toLowerCase())),
    links: new Set(),
  };
  const seen = new Map<string, { kind: keyof Known; key: string; chats: Set<string> }>();
  const note = (kind: keyof Known, key: string, chatId: string) => {
    const at = seen.get(`${kind} ${key}`) ?? { kind, key, chats: new Set<string>() };
    at.chats.add(chatId);
    seen.set(`${kind} ${key}`, at);
  };
  for (const { chatId, lines } of chats)
    for (const l of lines) {
      if (l.from !== "team") continue;
      const said = plainDigits(l.text);
      for (const m of said.match(LINK) ?? []) note("links", linkKey(m), chatId);
      const rest = said.replace(LINK, " ");
      for (const m of rest.match(EMAIL) ?? []) note("emails", m.toLowerCase(), chatId);
      for (const m of rest.match(PHONE) ?? []) note("phones", tail(m), chatId);
    }
  for (const { kind, key, chats } of seen.values())
    if (chats.size >= lessonLimits.minChats) known[kind].add(key);
  return known;
}

/** Left where something personal was. The AI is told never to repeat one, and code checks that. */
export const placeholders = ["[name]", "[number]", "[email]", "[link]"] as const;

/**
 * A message without what identifies someone: emails, phone, account and card numbers, links made for one
 * customer, and the names we know in this chat. Prices, times and the business's own details stay.
 */
export function withoutPersonal(text: string, names: string[], known: Known): string {
  const kept: string[] = [];
  let out = plainDigits(text)
    // Links first, and set aside, so a number inside one isn't taken for a phone number.
    .replace(LINK, (m) => {
      if (!known.links.has(linkKey(m))) return "[link]";
      kept.push(m);
      return `\uE000${kept.length - 1}\uE000`;
    })
    .replace(EMAIL, (m) => (known.emails.has(m.toLowerCase()) ? m : "[email]"))
    .replace(PHONE, (m) => (known.phones.has(tail(m)) || HOURS.test(m) ? m : "[number]"));
  for (const name of namesToHide(names))
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{M}])${literally(name)}(?![\\p{L}\\p{M}])`, "giu"), "[name]");
  return out
    .replace(/\[name\](\s+\[name\])+/g, "[name]")
    .replace(/\uE000(\d+)\uE000/g, (_, i) => kept[Number(i)] ?? "");
}

const literally = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each part of a name worth hiding, longest first. Titles and one or two letters aren't names. */
function namesToHide(names: string[]): string[] {
  const parts = names.flatMap((n) => [n.trim(), ...n.split(/[\s,.()~_|/-]+/)]);
  return [...new Set(parts.map((p) => p.trim()))]
    .filter((p) => (p.match(/\p{L}/gu) ?? []).length >= 3 && !/^(mr|mrs|ms|dr|the|and|for)$/i.test(p))
    .sort((a, b) => b.length - a.length)
    .slice(0, 40);
}

/* ------------------------------------------------------------------ similar questions together */

export type Group = {
  /** Positions in the list of exchanges. */
  members: number[];
  chats: number;
};

/** How alike two questions have to be to count as the same one before the AI looks at them. */
export const SAME = 0.7;

/**
 * Puts similar questions together: each joins the group it's most like, or starts one. Slow on purpose:
 * it hands the thread back every few items, because the same process is sending messages.
 */
export async function groupSimilar(
  vectors: number[][],
  chatOf: (i: number) => string,
  { same = SAME, pause = () => new Promise<void>((r) => setTimeout(r, 0)) } = {},
): Promise<Group[]> {
  const groups: { sum: Float32Array; norm: number; members: number[] }[] = [];
  for (const [i, raw] of vectors.entries()) {
    if (i % 40 === 39) await pause();
    const v = Float32Array.from(raw);
    const length = Math.hypot(...raw) || 1;
    for (let d = 0; d < v.length; d++) v[d] = (v[d] as number) / length;
    let best = -1;
    let score = same;
    for (const [g, group] of groups.entries()) {
      let dot = 0;
      for (let d = 0; d < v.length; d++) dot += (v[d] as number) * (group.sum[d] as number);
      if (dot / group.norm >= score) {
        score = dot / group.norm;
        best = g;
      }
    }
    if (best < 0) groups.push({ sum: v, norm: 1, members: [i] });
    else {
      const group = groups[best] as (typeof groups)[number];
      let sq = 0;
      for (let d = 0; d < v.length; d++) {
        const x = (group.sum[d] as number) + (v[d] as number);
        group.sum[d] = x;
        sq += x * x;
      }
      group.norm = Math.sqrt(sq) || 1;
      group.members.push(i);
    }
  }
  return groups
    .map((g) => ({ members: g.members, chats: new Set(g.members.map(chatOf)).size }))
    .sort((a, b) => b.chats - a.chats || b.members.length - a.members.length);
}

/* ------------------------------------------------------------------ what the AI is asked for */

const text = z.string().default("");

/** First: which groups are the same question, and which aren't for everyone. */
export const topicsInput = z.object({
  topics: z.array(
    z.object({
      question: text.describe("The question as a customer would ask it, short, without names or places."),
      groups: z.array(z.number()).describe("The numbers of every group that asks this."),
      sameForEveryone: z
        .boolean()
        .describe("true: any customer gets the same answer. false: it's about that customer's own case."),
    }),
  ),
});
export type TopicsInput = z.infer<typeof topicsInput>;

/** Then: what the team usually answers. */
export const answersInput = z.object({
  answers: z.array(
    z.object({
      topic: z.number().describe("The number of the question."),
      answer: text.describe("What the team answers, in their words. Empty when there's no clear answer."),
      from: z.array(z.number()).describe("The numbers of the replies it comes from."),
      varies: z.boolean().describe("true when the replies say different things (another price or rule)."),
    }),
  ),
});
export type AnswersInput = z.infer<typeof answersInput>;

/* ------------------------------------------------------------------ checking and flagging */

export type LessonFlag =
  /** The team gave different answers. */
  | "varies"
  /** It has a price or time, and the last reply saying so is months old. */
  | "old"
  /** The agent answers this with other numbers today (from the website, say). */
  | "differs";

const OLD_MS = 90 * 24 * HOUR;

/** Topics made of the groups the AI put together, each group used once, counted again by us. */
export function topicsFrom(input: TopicsInput, groups: Group[], chatOf: (i: number) => string) {
  const used = new Set<number>();
  const topics: { question: string; members: number[]; chats: number }[] = [];
  for (const t of input.topics) {
    const ids = [...new Set(t.groups)].filter((g) => groups[g - 1] && !used.has(g));
    for (const g of ids) used.add(g);
    const asked = t.question.replace(/\s+/g, " ").trim().slice(0, 200);
    const question = asked.charAt(0).toUpperCase() + asked.slice(1);
    if (!t.sameForEveryone || question.length < 4 || hasPlaceholder(question)) continue;
    const members = ids.flatMap((g) => (groups[g - 1] as Group).members);
    const chats = new Set(members.map(chatOf)).size;
    if (chats >= lessonLimits.minChats) topics.push({ question, members, chats });
  }
  return topics.sort((a, b) => b.chats - a.chats).slice(0, lessonLimits.lessons);
}

const hasPlaceholder = (s: string) =>
  placeholders.some((p) => s.includes(p)) || /\[(name|number|email|link)/i.test(s);

/**
 * The answer when it can be trusted, else null: every number in it stands in a reply it says it comes
 * from, and nothing personal is left in it.
 */
export function checkAnswer(
  a: AnswersInput["answers"][number],
  replies: { answer: string; at: Date }[],
  now = new Date(),
): { answer: string; flags: LessonFlag[] } | null {
  const answer = a.answer
    .replace(/[ \t]+/g, " ")
    .trim()
    .slice(0, 1_500);
  if (answer.length < 2 || hasPlaceholder(answer)) return null;
  const cited = [...new Set(a.from)].map((n) => replies[n - 1]).filter((r) => r !== undefined);
  if (!cited.length) return null;
  const there = numbersIn(cited.map((r) => r.answer).join("\n"));
  const numbers = [...numbersIn(answer)];
  if (!numbers.every((n) => there.has(n))) return null;
  const links = cited.flatMap((r) => (r.answer.match(LINK) ?? []).map(linkKey));
  if (!(answer.match(LINK) ?? []).every((l) => links.includes(linkKey(l)))) return null;
  // When the team last said these numbers, and whether the last numbers it gave were others.
  const withNumbers = replies
    .map((r) => ({ at: r.at.getTime(), said: numbersIn(r.answer) }))
    .filter((r) => r.said.size)
    .sort((x, y) => y.at - x.at);
  const saysThem = (r: { said: Set<number> }) => numbers.some((n) => r.said.has(n));
  const newest = withNumbers.find(saysThem)?.at ?? 0;
  const changed = numbers.length > 0 && !!withNumbers[0] && !saysThem(withNumbers[0]);
  return {
    answer,
    flags: [
      ...(a.varies || changed ? (["varies"] as const) : []),
      ...(numbers.length && now.getTime() - newest > OLD_MS ? (["old"] as const) : []),
    ],
  };
}

/** Whether the agent's own answer has numbers and none of them is the team's. */
export function saysOtherwise(team: string, agent: string): boolean {
  const a = numbersIn(team);
  const b = [...numbersIn(agent)];
  return a.size > 0 && b.length > 0 && !b.some((n) => a.has(n));
}

/** new: waiting for the owner. known: the agent already says the same, so there's nothing to decide. */
export type LessonStatus = "new" | "known" | "kept" | "skipped";
