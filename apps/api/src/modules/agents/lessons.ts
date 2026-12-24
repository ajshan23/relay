import { newId } from "@relay/core";
import { lessonLimits } from "@relay/core/chat-lessons";
import { seesEveryChat } from "@relay/core/permissions";
import { and, desc, eq, gte, inArray, lt, reachedStep, schema, sql } from "@relay/db";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { fail } from "../branches/access";
import { parseBody } from "../branches/routes";
import { type BranchEnv, canIn } from "../contacts/shared";

/*
 * Learning from the branch's own WhatsApp chats (/api/agents/lessons?branch=):
 *   GET  /          how many chats there are to learn from, the latest run, and what it suggests
 *   POST /          { agentId, agreed: true } starts reading (the worker's queue "learn", job "chats")
 *   POST /stop      stops it
 *   POST /:id       { action: "keep", question, answer } makes it a question and answer the agent uses;
 *                   { action: "skip" } leaves it out for good; { action: "undo" } takes a skip back
 * The suggestions come from everyone's chats, so only people who may change the agent AND see every chat
 * of the branch get any of this.
 */

const active = ["queued", "reading", "thinking"] as const;
/** A run with no sign of life for this long was lost (the worker or Redis went away). */
const LOST_MS = 5 * 60_000;

const decision = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("keep"),
    question: z.string().trim().min(3, "Write the question").max(500),
    answer: z.string().trim().min(1, "Write the answer").max(4000),
  }),
  z.object({ action: z.literal("skip") }),
  z.object({ action: z.literal("undo") }),
]);

/** Chats of the last months in which a person answered, up to `most` (where counting stops). */
export async function chatsToLearnFrom(
  db: AppContext["db"],
  orgId: string,
  branchId: string,
  most: number = lessonLimits.chats,
): Promise<number> {
  const since = new Date(Date.now() - lessonLimits.days * 86_400_000).toISOString();
  const [row] = (await db.execute(sql`
    select count(*)::int as n from (
      select 1 from conversation c
        join channel_account ca on ca.id = c.channel_account_id and ca.type = 'whatsapp'
       where c.organization_id = ${orgId} and c.branch_id = ${branchId}
         and c.kind = 'direct' and c.last_message_at > ${since}::timestamptz at time zone 'UTC'
         and exists (select 1 from message m where m.conversation_id = c.id
                       and m.direction = 'outbound' and m.sender_type = 'user' and m.type <> 'note')
       limit ${most}) x`)) as unknown as { n: number }[];
  return row?.n ?? 0;
}

/** How far a number's old chats have been copied over from the phone (0-100), while that's going on. */
export async function copyingChats(
  db: AppContext["db"],
  orgId: string,
  branchId: string,
): Promise<number | null> {
  const A = schema.channelAccount;
  const rows = await db
    .select({ meta: A.providerMeta })
    .from(A)
    .where(
      and(
        eq(A.organizationId, orgId),
        eq(A.branchId, branchId),
        eq(A.type, "whatsapp"),
        sql`${A.providerMeta} #>> '{coexistence,history,status}' in ('requested', 'importing')`,
      ),
    );
  const going = rows
    .map((r) => (r.meta as schema.WhatsAppProviderMeta | null)?.coexistence?.history)
    // Meta sometimes never sends the last part: after a day, what's here is what there is.
    .filter((h) => h?.updatedAt && Date.now() - new Date(h.updatedAt).getTime() < 86_400_000);
  return going.length ? Math.min(...going.map((h) => h?.progress ?? 0)) : null;
}

export function lessonRoutes(
  ctx: AppContext,
  /** Has a knowledge source read and made findable. */
  index: (sourceId: string, revision: number) => Promise<unknown>,
) {
  const app = new Hono<BranchEnv>();
  const R = schema.chatLessonRun;
  const L = schema.chatLesson;
  const K = schema.knowledgeSource;

  const allowed = (c: Context<BranchEnv>) =>
    canIn(c, "agent.manage") && seesEveryChat(c.var.access, c.var.branchId);
  const runs = (c: Context<BranchEnv>) =>
    and(eq(R.organizationId, c.var.access.orgId), eq(R.branchId, c.var.branchId));
  const lessons = (c: Context<BranchEnv>) =>
    and(eq(L.organizationId, c.var.access.orgId), eq(L.branchId, c.var.branchId));

  const endLost = (c: Context<BranchEnv>) =>
    ctx.db
      .update(R)
      .set({ status: "failed", error: "This stopped before it finished. Try again.", finishedAt: new Date() })
      .where(and(runs(c), inArray(R.status, [...active]), lt(R.updatedAt, new Date(Date.now() - LOST_MS))));

  app.get("/", async (c) => {
    if (!allowed(c)) return c.json({ allowed: false });
    await endLost(c);
    const [chats, importing, latest, found] = await Promise.all([
      chatsToLearnFrom(ctx.db, c.var.access.orgId, c.var.branchId),
      copyingChats(ctx.db, c.var.access.orgId, c.var.branchId),
      ctx.db.select().from(R).where(runs(c)).orderBy(desc(R.createdAt)).limit(1),
      ctx.db
        .select({
          id: L.id,
          question: L.question,
          answer: L.answer,
          chats: L.chats,
          flags: L.flags,
          agentAnswer: L.agentAnswer,
          status: L.status,
        })
        .from(L)
        .where(and(lessons(c), inArray(L.status, ["new", "known"])))
        .orderBy(desc(L.chats), L.createdAt, L.id),
    ]);
    const run = latest[0];
    return c.json({
      allowed: true,
      chats,
      enough: chats >= lessonLimits.worthTrying,
      importing,
      run: run
        ? {
            id: run.id,
            status: run.status,
            chats: run.chats,
            questions: run.questions,
            error: run.error,
            finishedAt: run.finishedAt,
          }
        : null,
      lessons: found.filter((l) => l.status === "new"),
      /** Often asked, and the agent already says the same. */
      known: found
        .filter((l) => l.status === "known")
        .map(({ id, question, chats }) => ({ id, question, chats })),
    });
  });

  app.post("/", async (c) => {
    if (!allowed(c)) return fail(c, 403, "forbidden");
    const parsed = await parseBody(c, z.object({ agentId: z.string(), agreed: z.literal(true) }));
    if ("error" in parsed) return parsed.error;
    await endLost(c);
    const A = schema.aiAgent;
    const [agent] = await ctx.db
      .select({ id: A.id })
      .from(A)
      .where(
        and(
          eq(A.id, parsed.data.agentId),
          eq(A.organizationId, c.var.access.orgId),
          eq(A.branchId, c.var.branchId),
        ),
      );
    if (!agent) return fail(c, 404, "not_found");
    const { worthTrying } = lessonLimits;
    if ((await chatsToLearnFrom(ctx.db, c.var.access.orgId, c.var.branchId, worthTrying)) < worthTrying)
      return fail(c, 422, "too_few", "There aren't enough chats to learn from yet.");
    const [today] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(R)
      .where(and(runs(c), gte(R.createdAt, new Date(Date.now() - 86_400_000))));
    if ((today?.n ?? 0) >= lessonLimits.runsPerDay)
      return fail(c, 429, "too_many", "You've done this a few times today. Try again tomorrow.");
    const id = newId("chatLessonRun");
    const [run] = await ctx.db
      .insert(R)
      .values({
        id,
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        agentId: agent.id,
        createdByUserId: c.var.access.userId,
      })
      .onConflictDoNothing()
      .returning({ id: R.id });
    // Two clicks, or a second tab: the first one is already on it.
    if (!run) return fail(c, 409, "already_reading", "Your chats are already being read.");
    await enqueue(
      ctx.queues.learn,
      "chats",
      { runId: id },
      { jobId: id, attempts: 2, removeOnComplete: true, removeOnFail: 100 },
    );
    return c.json({ run: { id } }, 201);
  });

  app.post("/stop", async (c) => {
    if (!allowed(c)) return fail(c, 403, "forbidden");
    await ctx.db
      .update(R)
      .set({ status: "failed", error: "You stopped this.", updatedAt: new Date(), finishedAt: new Date() })
      .where(and(runs(c), inArray(R.status, [...active])));
    return c.json({ ok: true });
  });

  app.post("/:id", async (c) => {
    if (!allowed(c)) return fail(c, 403, "forbidden");
    const parsed = await parseBody(c, decision);
    if ("error" in parsed) return parsed.error;
    const d = parsed.data;
    const one = and(lessons(c), eq(L.id, c.req.param("id")));
    const by = { decidedByUserId: c.var.access.userId, decidedAt: new Date() };

    if (d.action !== "keep") {
      const undo = d.action === "undo";
      const rows = await ctx.db
        .update(L)
        .set(undo ? { status: "new", decidedByUserId: null, decidedAt: null } : { status: "skipped", ...by })
        .where(and(one, eq(L.status, undo ? "skipped" : "new")))
        .returning({ id: L.id });
      return rows.length ? c.json({ ok: true }) : fail(c, 404, "not_found");
    }

    // Together, so two clicks never make two answers.
    const source = await ctx.db.transaction(async (tx) => {
      const [taken] = await tx
        .update(L)
        .set({ status: "kept", question: d.question, answer: d.answer, ...by })
        .where(and(one, eq(L.status, "new")))
        .returning({ id: L.id });
      if (!taken) return null;
      const [made] = await tx
        .insert(K)
        .values({
          id: newId("knowledgeSource"),
          organizationId: c.var.access.orgId,
          branchId: c.var.branchId,
          createdByUserId: c.var.access.userId,
          kind: "qa",
          title: d.question,
          qa: { question: d.question, answer: d.answer },
        })
        .returning();
      if (made) await tx.update(L).set({ sourceId: made.id }).where(eq(L.id, taken.id));
      return made ?? null;
    });
    if (!source) return fail(c, 404, "not_found", "That one has already been decided.");
    await index(source.id, source.revision);
    await reachedStep(ctx.db, c.var.access.orgId, "chats_learned");
    return c.json({ sourceId: source.id }, 201);
  });

  return app;
}
