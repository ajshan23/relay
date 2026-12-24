import { randomUUID } from "node:crypto";
import {
  costMicros,
  type Embedder,
  groupTopics,
  type ModelCaller,
  type ModelResponse,
  usualAnswers,
} from "@relay/agent";
import { newId } from "@relay/core";
import {
  answersInput,
  type ChatLessonLine,
  checkAnswer,
  type Exchange,
  exchangesIn,
  groupSimilar,
  lessonLimits,
  ownDetails,
  saysOtherwise,
  topicsFrom,
  withoutAutomatic,
  withoutPersonal,
} from "@relay/core/chat-lessons";
import { numbersIn } from "@relay/core/learn";
import { and, type createDb, eq, inArray, ne, recordAiUsage, schema, sql } from "@relay/db";
import { reportError } from "@relay/errors";
import type { QuestionAsker } from "./check-answers";

/*
 * Learning from the branch's own chats (queue "learn", job "chats", id the run's id). Reads its
 * WhatsApp chats of the last six months, finds the questions a person from the team answered, takes
 * personal details out, puts the same questions together and words the usual answer to each. What comes
 * out are suggestions (chat_lesson): the agent learns one only when someone keeps it.
 *
 * Nothing leaves our servers before the personal details are out. Running it again after a crash
 * starts over: suggestions are only written at the very end, all at once.
 */

type Db = ReturnType<typeof createDb>["db"];
type Run = typeof schema.chatLessonRun.$inferSelect;
export type ChatLessonJob = { runId: string };
/** 512 numbers a question are plenty to tell them apart, and three times faster to compare. */
export const lessonDimensions = 512;

const active = ["queued", "reading", "thinking"] as const;
const CHATS_AT_ONCE = 200;
const EMBED_BATCH = 200;
/** Groups shown to the AI. The rest were asked once or twice. */
const GROUPS = 120;
/** Replies it sees per question, newest first. */
const REPLIES = 8;
const TOPICS_AT_ONCE = 7;
/** This alike, it's a question someone has already answered or decided on. */
const ALREADY = 0.8;
const ASK_AT_ONCE = 4;
const ASK_MS = 25_000;

type Chat = { chatId: string; names: string[]; lines: ChatLessonLine[] };

/** The run was stopped or replaced while we worked: leave quietly. */
class Stopped extends Error {}

export type ChatLessonDeps = {
  db: Db;
  callModel: ModelCaller | null;
  models: string[];
  /** Must give vectors of `lessonDimensions`. */
  embed: Embedder | null;
  /** Tries a question on the agent (see check-answers.ts). */
  ask?: QuestionAsker | null;
};

export function createChatLessonProcessor(deps: ChatLessonDeps) {
  const { db } = deps;
  const R = schema.chatLessonRun;
  const L = schema.chatLesson;
  const working = (run: Run) => and(eq(R.id, run.id), inArray(R.status, [...active]));

  return async (job: { data: ChatLessonJob }) => {
    const [run] = await db.select().from(R).where(eq(R.id, job.data.runId));
    if (!run || !active.some((s) => s === run.status)) return;
    try {
      await learn(run);
    } catch (err) {
      if (err instanceof Stopped) return;
      reportError(err, { area: "learning from chats", orgId: run.organizationId });
      await db
        .update(R)
        .set({
          status: "failed",
          error: "Something went wrong while reading your chats. Try again.",
          updatedAt: new Date(),
          finishedAt: new Date(),
        })
        .where(working(run));
    }
  };

  async function save(run: Run, set: Partial<typeof R.$inferInsert>) {
    const rows = await db
      .update(R)
      .set({ ...set, updatedAt: new Date() })
      .where(working(run))
      .returning({ id: R.id });
    if (!rows.length) throw new Stopped();
  }

  async function learn(run: Run) {
    const { callModel, embed } = deps;
    if (!callModel || !embed) throw new Error("The AI isn't set up on this server.");
    await save(run, { status: "reading" });
    const chats = withoutAutomatic(await readChats(run));
    const known = ownDetails(chats, await ownNumbers(run));
    const team = await teamNames(run);
    const exchanges = chats
      .flatMap((c) =>
        exchangesIn(c.chatId, c.lines).map((e) => ({
          ...e,
          question: withoutPersonal(e.question, [...c.names, ...team], known),
          answer: withoutPersonal(e.answer, [...c.names, ...team], known),
        })),
      )
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, lessonLimits.exchanges);
    await save(run, { status: "thinking", chats: chats.length, questions: exchanges.length });

    const found = exchanges.length ? await workOut(run, exchanges, callModel, embed) : [];
    await db.transaction(async (tx) => {
      const rows = await tx
        .update(R)
        .set({ status: "ready", updatedAt: new Date(), finishedAt: new Date() })
        .where(working(run))
        .returning({ id: R.id });
      if (!rows.length) throw new Stopped();
      // Fresh suggestions take the place of the ones nobody decided on.
      await tx.delete(L).where(and(eq(L.branchId, run.branchId), inArray(L.status, ["new", "known"])));
      if (found.length)
        await tx.insert(L).values(
          found.map((f) => ({
            id: newId("chatLesson"),
            runId: run.id,
            organizationId: run.organizationId,
            branchId: run.branchId,
            ...f,
          })),
        );
    });
  }

  // ------------------------------------------------------------------ reading

  /** The branch's direct WhatsApp chats in which a person answered, newest first. Not test chats. */
  async function readChats(run: Run): Promise<Chat[]> {
    const since = new Date(Date.now() - lessonLimits.days * 86_400_000).toISOString();
    const ids = (await db.execute(sql`
      select c.id, ct.name, i.profile_name as profile
        from conversation c
        join channel_account ca on ca.id = c.channel_account_id and ca.type = 'whatsapp'
        left join contact ct on ct.id = c.contact_id
        left join contact_identity i on i.id = c.contact_identity_id
       where c.organization_id = ${run.organizationId} and c.branch_id = ${run.branchId}
         and c.kind = 'direct' and c.last_message_at > ${since}::timestamptz at time zone 'UTC'
         and not exists (select 1 from agent_tester t where t.contact_id = c.contact_id)
         and exists (select 1 from message m where m.conversation_id = c.id
                       and m.direction = 'outbound' and m.sender_type = 'user' and m.type <> 'note')
       order by c.last_message_at desc
       limit ${lessonLimits.chats}`)) as unknown as {
      id: string;
      name: string | null;
      profile: string | null;
    }[];

    const chats = new Map<string, Chat>(
      ids.map((c) => [
        c.id,
        { chatId: c.id, names: [c.name, c.profile].filter((n): n is string => !!n), lines: [] },
      ]),
    );
    for (let i = 0; i < ids.length; i += CHATS_AT_ONCE) {
      const some = ids.slice(i, i + CHATS_AT_ONCE).map((c) => c.id);
      const rows = (await db.execute(sql`
        select conversation_id as chat, direction, sender_type as sender, type, sent_at as at,
               broadcast_id is not null or automation_id is not null as sent_by_system,
               left(coalesce(content ->> 'text', content -> 'media' ->> 'caption', ''), 1500) as text,
               left(content ->> 'transcript', 1500) as transcript
          from message
         where conversation_id in ${some}
           and organization_id = ${run.organizationId}
           and sent_at > ${since}::timestamptz at time zone 'UTC'
           and type not in ('note', 'reaction', 'call', 'system')
         order by conversation_id, sent_at, id`)) as unknown as Row[];
      for (const r of rows) chats.get(r.chat)?.lines.push(lineOf(r));
      await save(run, { chats: Math.min(i + CHATS_AT_ONCE, ids.length) });
    }
    return [...chats.values()];
  }

  /** The business's own phone numbers, which its answers may give out. */
  async function ownNumbers(run: Run): Promise<string[]> {
    const rows = await db
      .select({ phone: schema.channelAccount.displayPhone })
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.organizationId, run.organizationId));
    return rows.map((r) => r.phone).filter((p): p is string => !!p);
  }

  async function teamNames(run: Run): Promise<string[]> {
    const rows = await db
      .select({ name: schema.user.name })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(eq(schema.member.organizationId, run.organizationId));
    return rows.map((r) => r.name);
  }

  // ------------------------------------------------------------------ working it out

  async function workOut(run: Run, exchanges: Exchange[], callModel: ModelCaller, embed: Embedder) {
    const [org] = await db
      .select({ name: schema.organization.name })
      .from(schema.organization)
      .where(eq(schema.organization.id, run.organizationId));
    const ask = { models: deps.models, businessName: org?.name ?? "the business" };
    const count = (r: ModelResponse) => used(run, r.model, r.usage, r.latencyMs);
    const vectorsOf = (texts: string[]) => embedAll(run, texts, embed);

    const unique = [...new Set(exchanges.map((e) => e.question))];
    const vectors = await vectorsOf(unique);
    const at = new Map(unique.map((q, i) => [q, i]));
    const vectorOf = (i: number) =>
      vectors[at.get((exchanges[i] as Exchange).question) as number] as number[];
    const chatOf = (i: number) => (exchanges[i] as Exchange).chatId;
    const groups = (
      await groupSimilar(
        exchanges.map((_, i) => vectorOf(i)),
        chatOf,
      )
    ).slice(0, GROUPS);
    await save(run, {});

    const grouped = await groupTopics(
      callModel,
      {
        ...ask,
        groups: groups.map((g) => ({
          chats: g.chats,
          examples: [...new Set(g.members.map((m) => (exchanges[m] as Exchange).question))].slice(0, 4),
        })),
      },
      count,
    );
    const topics = await withoutDecided(run, topicsFrom(grouped, groups, chatOf), vectorsOf);
    await save(run, {});
    if (!topics.length) return [];

    const withReplies = topics.map((t) => ({
      ...t,
      // The newest reply of each chat, so one long chat doesn't speak for everyone.
      replies: [
        ...new Map(
          t.members
            .map((m) => exchanges[m] as Exchange)
            .sort((a, b) => a.at.getTime() - b.at.getTime())
            .map((e) => [e.chatId, e]),
        ).values(),
      ]
        .sort((a, b) => b.at.getTime() - a.at.getTime())
        .slice(0, REPLIES),
    }));
    const parts = [];
    for (let i = 0; i < withReplies.length; i += TOPICS_AT_ONCE)
      parts.push(withReplies.slice(i, i + TOPICS_AT_ONCE));
    const answered = await Promise.all(
      parts.map(async (part) => {
        const { answers } = answersInput.parse(
          await usualAnswers(callModel, { ...ask, topics: part }, count),
        );
        return part.flatMap((t, i) => {
          const said = answers.find((a) => a.topic === i + 1);
          const ok = said && checkAnswer(said, t.replies);
          return ok ? [{ question: t.question, chats: t.chats, ...ok }] : [];
        });
      }),
    );
    await save(run, {});
    return compare(run, answered.flat());
  }

  /** Leaves out what was kept, skipped, or already has a question and answer. */
  async function withoutDecided<T extends { question: string }>(
    run: Run,
    topics: T[],
    vectorsOf: (texts: string[]) => Promise<number[][]>,
  ): Promise<T[]> {
    const K = schema.knowledgeSource;
    const [decided, answers] = await Promise.all([
      db
        .select({ question: L.question })
        .from(L)
        .where(and(eq(L.branchId, run.branchId), inArray(L.status, ["kept", "skipped"]))),
      db
        .select({ question: K.title })
        .from(K)
        .where(and(eq(K.branchId, run.branchId), eq(K.kind, "qa"), ne(K.status, "failed")))
        .limit(500),
    ]);
    const before = [...new Set([...decided, ...answers].map((d) => d.question))];
    if (!before.length || !topics.length) return topics;
    const all = await vectorsOf([...before, ...topics.map((t) => t.question)]);
    const old = all.slice(0, before.length);
    return topics.filter((_, i) => {
      const v = all[before.length + i] as number[];
      return !old.some((o) => cosine(o, v) >= ALREADY);
    });
  }

  /** Asks the agent each question: what she already says the same needs no decision. */
  async function compare(
    run: Run,
    lessons: { question: string; answer: string; chats: number; flags: ("varies" | "old" | "differs")[] }[],
  ) {
    const out = lessons.map((l) => ({
      ...l,
      status: "new" as "new" | "known",
      agentAnswer: null as string | null,
    }));
    const { ask } = deps;
    const { agentId } = run;
    if (!ask || !agentId) return out;
    let next = 0;
    const one = async () => {
      while (next < out.length) {
        const l = out[next++] as (typeof out)[number];
        const r = await Promise.race([
          ask(agentId, l.question),
          new Promise<null>((done) => setTimeout(done, ASK_MS, null).unref()),
        ]).catch(() => null);
        if (!r?.answered || !r.text) continue;
        if (saysOtherwise(l.answer, r.text)) {
          l.flags = [...l.flags, "differs"];
          l.agentAnswer = r.text.slice(0, 600);
          continue;
        }
        // Only numbers can be compared for sure: every one the team gives, she gives too.
        const hers = numbersIn(r.text);
        const theirs = [...numbersIn(l.answer)];
        if (theirs.length && theirs.every((n) => hers.has(n))) l.status = "known";
      }
    };
    await Promise.all(Array.from({ length: ASK_AT_ONCE }, one));
    return out;
  }

  // ------------------------------------------------------------------ usage

  async function embedAll(run: Run, texts: string[], embed: Embedder): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const res = await embed(texts.slice(i, i + EMBED_BATCH));
      out.push(...res.embeddings);
      await used(run, res.model, { inputTokens: res.tokens, cachedTokens: 0, outputTokens: 0 }, null);
    }
    return out;
  }

  function used(run: Run, model: string, usage: ModelResponse["usage"], latencyMs: number | null) {
    return recordAiUsage(db, {
      id: newId("aiUsage"),
      organizationId: run.organizationId,
      branchId: run.branchId,
      agentId: run.agentId,
      stepKey: `chats:${run.id}:${randomUUID()}`,
      kind: "learn",
      model,
      inputTokens: Math.round(usage.inputTokens),
      cachedTokens: usage.cachedTokens,
      outputTokens: usage.outputTokens,
      costMicros: costMicros(model, usage),
      latencyMs,
    });
  }
}

type Row = {
  chat: string;
  direction: "inbound" | "outbound";
  sender: "contact" | "user" | "bot" | "ai_agent" | "system";
  type: string;
  at: string | Date;
  sent_by_system: boolean;
  text: string;
  transcript: string | null;
};

/**
 * Who said it, for learning. A customer's photo, a tap on a button or a voice note nobody transcribed
 * is "other": the reply to it answers something we can't read.
 */
function lineOf(r: Row): ChatLessonLine {
  const at = r.at instanceof Date ? r.at : new Date(`${r.at.replace(" ", "T")}Z`);
  if (r.direction === "inbound") {
    const text = r.type === "text" ? r.text : r.type === "audio" ? (r.transcript ?? "") : "";
    return { from: text.trim() ? "customer" : "other", text, at };
  }
  const typed = r.sender === "user" && !r.sent_by_system && r.type !== "template" && !!r.text.trim();
  return { from: typed ? "team" : "other", text: typed ? r.text : "", at };
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] as number) * (b[i] as number);
    x += (a[i] as number) ** 2;
    y += (b[i] as number) ** 2;
  }
  return dot / (Math.sqrt(x * y) || 1);
}
