import { aiConfigured, defaultMonthlyCredits, speechConfigured } from "@relay/agent";
import { fileStorage, newId } from "@relay/core";
import { agentPatchSchema, agentSettingsSchema, agentStarters } from "@relay/core/agents";
import { tryLimits } from "@relay/core/try-link";
import {
  aiCredits,
  and,
  bookingSettingsOf,
  desc,
  eq,
  gte,
  isNull,
  monthStart,
  reachedStep,
  schema,
  sql,
  storeFile,
  sum,
} from "@relay/db";
import { reportError } from "@relay/errors";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { useUp } from "../../lib/limit";
import { requireFeature, requireRoom } from "../../lib/plan";
import { requireSession } from "../auth/session";
import { can, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";
import { type BranchEnv, canIn, requireBranch, requirePermission } from "../contacts/shared";
import { assignableUsers } from "../conversations/access";
import { registerTaskRoutes } from "./google-tasks";
import { lessonRoutes } from "./lessons";
import { publicAgent, registerTestingRoutes } from "./testing";
import { registerToolRoutes } from "./tools";
import { registerLinkRoutes } from "./try-link";
import { tryTurn } from "./try-turn";

/*
 * The AI agent ("Mira") of the selected branch (?branch=):
 *   GET    /api/agents                    the branch's agents, credits, whether AI is set up
 *   POST   /api/agents                    create one (from a starter or blank)
 *   PATCH  /api/agents/:id                Teach / Go live settings
 *   POST   /api/agents/:id/status         { status: live | paused | draft, answerUnclaimed?, afterHours? }
 *   DELETE /api/agents/:id
 *   POST   /api/agents/:id/try            one turn on a pretend chat (nothing reaches WhatsApp)
 *   …/api/agents/:id/link                  a link to try it on a phone (try-link.ts)
 *   …/api/agents/:id/testing               only testers, on the real number (testing.ts)
 *   GET    /api/agents/knowledge          what the branch's agents know
 *   POST   /api/agents/knowledge          a note, a Q&A pair or a web page
 *   POST   /api/agents/knowledge/file     a PDF, Word or text file, or a photo (multipart "file")
 *   PATCH  /api/agents/knowledge/:id      edit (re-indexed)
 *   POST   /api/agents/knowledge/:id/reindex
 *   DELETE /api/agents/knowledge/:id
 *   GET    /api/agents/gaps               questions the agent couldn't answer
 *   POST   /api/agents/gaps/:id/answer    { answer } → a Q&A source; POST /api/agents/gaps/:id/dismiss
 *   …/api/agents/lessons                   answers found in the branch's own chats (lessons.ts)
 *   GET    /api/agents/usage              this month's credits and cost
 *   …/api/agents/:id/tools                 the agent's own tools (see tools.ts)
 *   …/api/agents/google-tasks              the branch's Google Tasks for follow-ups (google-tasks.ts)
 * Owners, admins and the branch's managers may change things; anyone in the branch may look.
 */

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const fileTypes: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  // Photos of price lists and menus: their words are read.
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

const knowledgeBody = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    title: z.string().trim().min(1, "Give it a title").max(120),
    body: z.string().trim().min(1, "Write something").max(50_000),
  }),
  z.object({
    kind: z.literal("qa"),
    question: z.string().trim().min(3, "Write the question").max(500),
    answer: z.string().trim().min(1, "Write the answer").max(4000),
  }),
  z.object({
    kind: z.literal("website"),
    url: z
      .string()
      .trim()
      .refine(
        (u) => URL.canParse(u) && /^https?:\/\//i.test(u),
        "Enter a full web address, starting with https://",
      ),
  }),
]);

const tryBody = z.object({
  messages: z
    .array(z.object({ from: z.enum(["customer", "agent"]), text: z.string().trim().min(1).max(2000) }))
    .min(1)
    .max(40),
  contactName: z.string().max(80).optional(),
});

export function agentRoutes(ctx: AppContext) {
  const app = new Hono<BranchEnv>();
  app.use(requireSession, requireOrg(ctx), requireBranch(ctx), requirePermission("agent.view"));
  const A = schema.aiAgent;
  const K = schema.knowledgeSource;

  async function canManage(c: Context<BranchEnv>) {
    return canIn(c, "agent.manage");
  }
  const agentIn = (c: Context<BranchEnv>, id: string) =>
    and(eq(A.id, id), eq(A.organizationId, c.var.access.orgId), eq(A.branchId, c.var.branchId));
  const sourceIn = (c: Context<BranchEnv>, id: string) =>
    and(eq(K.id, id), eq(K.organizationId, c.var.access.orgId), eq(K.branchId, c.var.branchId));

  // Before the /:id routes, so "google-tasks" isn't taken for an agent id.
  registerTaskRoutes(app, ctx, { canManage });

  /** Queues indexing for a source's current revision. */
  const index = (sourceId: string, revision: number) =>
    enqueue(
      ctx.queues.knowledge,
      "index",
      { sourceId, revision },
      { jobId: `index_${sourceId}_${revision}`, attempts: 3, backoff: { type: "exponential", delay: 5_000 } },
    );

  app.route("/lessons", lessonRoutes(ctx, index));

  /** A unique answer-unclaimed violation (another live agent in this branch already does it). */
  async function saveAgent(c: Context<BranchEnv>, run: () => Promise<Response>) {
    try {
      return await run();
    } catch (err) {
      const e = err as { code?: string; cause?: { code?: string } };
      if (e.code === "23505" || e.cause?.code === "23505")
        return fail(
          c,
          409,
          "unclaimed_taken",
          "Another live agent in this branch already answers chats nobody picked up.",
        );
      throw err;
    }
  }

  // ------------------------------------------------------------------ agents

  app.get("/", async (c) => {
    const agents = await ctx.db
      .select()
      .from(A)
      .where(and(eq(A.organizationId, c.var.access.orgId), eq(A.branchId, c.var.branchId)))
      .orderBy(A.createdAt);
    const [sources] = await ctx.db
      .select({
        ready: sql<number>`count(*) filter (where ${K.status} = 'ready')::int`,
        all: sql<number>`count(*)::int`,
      })
      .from(K)
      .where(and(eq(K.organizationId, c.var.access.orgId), eq(K.branchId, c.var.branchId)));
    const credits = await aiCredits(ctx.db, c.var.access.orgId, defaultMonthlyCredits);
    const opening = await bookingSettingsOf(ctx.db, c.var.access.orgId, c.var.branchId);
    return c.json({
      agents: agents.map(publicAgent),
      /** When the business is open, for "only when we're closed". */
      opening: { hours: opening.hours, closedDates: opening.closedDates, timezone: opening.timezone },
      knowledge: sources ?? { ready: 0, all: 0 },
      credits,
      aiReady: aiConfigured(ctx.config),
      voiceReady: speechConfigured(ctx.config),
      canManage: await canManage(c),
      starters: agentStarters,
    });
  });

  app.post("/", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(
      c,
      z.object({ starter: z.string().optional(), name: z.string().trim().max(40).optional() }),
    );
    if ("error" in parsed) return parsed.error;
    const room = await requireRoom(c, ctx, c.var.access.orgId, "aiAgents");
    if (room) return room;
    const starter = agentStarters.find((s) => s.id === parsed.data.starter);
    const settings = agentSettingsSchema.parse({
      name: parsed.data.name || "Mira",
      role: starter?.role ?? "",
      instructions: starter?.instructions ?? "",
      handoff: {},
    });
    const [row] = await ctx.db
      .insert(A)
      .values({
        id: newId("aiAgent"),
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        createdByUserId: c.var.access.userId,
        ...settings,
      })
      .returning();
    if (!row) return fail(c, 500, "not_saved");
    return c.json({ agent: publicAgent(row) }, 201);
  });

  app.patch("/:id", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(c, agentPatchSchema);
    if ("error" in parsed) return parsed.error;
    // Voice replies and answering calls are plan features: switching one on needs the plan. One that's
    // already on (from before a downgrade) doesn't block other changes, and can always be turned off.
    const turningOn = (next: string | undefined, now: string | undefined) =>
      !!next && next !== "off" && (now ?? "off") === "off";
    if (
      (parsed.data.voiceReplies && parsed.data.voiceReplies !== "off") ||
      (parsed.data.answerCalls && parsed.data.answerCalls !== "off")
    ) {
      const [now] = await ctx.db
        .select({ voiceReplies: A.voiceReplies, answerCalls: A.answerCalls })
        .from(A)
        .where(agentIn(c, c.req.param("id")));
      if (turningOn(parsed.data.voiceReplies, now?.voiceReplies)) {
        const locked = await requireFeature(c, ctx, c.var.access.orgId, "voiceReplies");
        if (locked) return locked;
      }
      if (turningOn(parsed.data.answerCalls, now?.answerCalls)) {
        const locked = await requireFeature(c, ctx, c.var.access.orgId, "aiCalls");
        if (locked) return locked;
      }
    }
    // Mira hands chats to someone who can reply in this branch.
    const handTo = parsed.data.handoff?.assignToUserId;
    if (handTo) {
      const people = await assignableUsers(ctx, c.var.access.orgId, c.var.branchId);
      if (!people.some((p) => p.id === handTo))
        return fail(c, 422, "invalid_assignee", "That person can't reply to chats in this branch.");
    }
    const set = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
    return saveAgent(c, async () => {
      const [row] = await ctx.db
        .update(A)
        .set({ ...set, updatedAt: new Date() })
        .where(agentIn(c, c.req.param("id")))
        .returning();
      if (!row) return fail(c, 404, "not_found");
      return c.json({ agent: publicAgent(row) });
    });
  });

  app.post("/:id/status", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(
      c,
      z.object({
        status: z.enum(["draft", "live", "paused"]),
        /** Going live: also answer new chats nobody picked up (or only the ones automations hand over). */
        answerUnclaimed: z.boolean().optional(),
        /** … and only while the business is closed. */
        afterHours: z.boolean().optional(),
      }),
    );
    if ("error" in parsed) return parsed.error;
    if (parsed.data.status === "live") {
      const [a] = await ctx.db
        .select()
        .from(A)
        .where(agentIn(c, c.req.param("id")));
      if (!a) return fail(c, 404, "not_found");
      if (!a.instructions.trim() && !a.role.trim())
        return fail(c, 422, "not_ready", "Tell the agent what its job is (Teach) before putting it live.");
      if (!aiConfigured(ctx.config))
        return fail(c, 422, "ai_not_configured", "The AI isn't set up on this server yet (no AI key).");
    }
    return saveAgent(c, async () => {
      const [row] = await ctx.db
        .update(A)
        .set({
          status: parsed.data.status,
          ...(parsed.data.answerUnclaimed === undefined
            ? {}
            : { answerUnclaimed: parsed.data.answerUnclaimed }),
          ...(parsed.data.afterHours === undefined ? {} : { afterHours: parsed.data.afterHours }),
          // Live, paused or set back: the test is over, and its code with it.
          testCode: null,
          testCodeExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(agentIn(c, c.req.param("id")))
        .returning();
      if (!row) return fail(c, 404, "not_found");
      if (row.status === "live") await reachedStep(ctx.db, row.organizationId, "live");
      return c.json({ agent: publicAgent(row) });
    });
  });

  app.delete("/:id", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const [row] = await ctx.db
      .delete(A)
      .where(agentIn(c, c.req.param("id")))
      .returning({ id: A.id });
    if (!row) return fail(c, 404, "not_found");
    return c.json({ ok: true });
  });

  /** One turn of the real harness on a pretend chat: the reply plus what the agent looked at. */
  app.post("/:id/try", async (c) => {
    if (!canIn(c, "agent.try"))
      return fail(c, 403, "forbidden", "You don't have access to try the AI agent.");
    const parsed = await parseBody(c, tryBody);
    if ("error" in parsed) return parsed.error;
    if (!aiConfigured(ctx.config))
      return fail(c, 422, "ai_not_configured", "The AI isn't set up on this server yet (no AI key).");
    const [agent] = await ctx.db
      .select()
      .from(A)
      .where(agentIn(c, c.req.param("id")));
    if (!agent) return fail(c, 404, "not_found");
    // Tests are free, so there's a cap on them. When it can't be counted, the team still gets its answer.
    const room = await useUp(ctx, [
      { key: `try-business:${agent.organizationId}`, max: tryLimits.businessDay, seconds: 86_400 },
    ]);
    if (room === "full")
      return fail(c, 429, "too_many", "That's a lot of test messages for one day. Try again tomorrow.");
    try {
      const result = await tryTurn(ctx, agent, parsed.data);
      await ctx.db.update(A).set({ triedAt: new Date() }).where(eq(A.id, agent.id));
      await reachedStep(ctx.db, agent.organizationId, "tried");
      return c.json(result);
    } catch (err) {
      reportError(err, { area: "ai agent", orgId: c.var.access.orgId, group: "try it" });
      return fail(c, 502, "ai_failed", `The AI didn't answer: ${(err as Error).message.slice(0, 200)}`);
    }
  });

  registerToolRoutes(app, ctx, { canManage, agentIn });
  registerLinkRoutes(app, ctx, { canManage, agentIn });
  registerTestingRoutes(app, ctx, { canManage, agentIn });

  // ------------------------------------------------------------------ knowledge

  app.get("/knowledge", async (c) => {
    const rows = await ctx.db
      .select({
        id: K.id,
        kind: K.kind,
        title: K.title,
        body: K.body,
        qa: K.qa,
        url: K.url,
        fileName: K.fileName,
        status: K.status,
        error: K.error,
        chunkCount: K.chunkCount,
        updatedAt: K.updatedAt,
        indexedAt: K.indexedAt,
      })
      .from(K)
      .where(and(eq(K.organizationId, c.var.access.orgId), eq(K.branchId, c.var.branchId)))
      .orderBy(desc(K.updatedAt));
    return c.json({ sources: rows });
  });

  app.post("/knowledge", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(c, knowledgeBody);
    if ("error" in parsed) return parsed.error;
    const b = parsed.data;
    const [row] = await ctx.db
      .insert(K)
      .values({
        id: newId("knowledgeSource"),
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        createdByUserId: c.var.access.userId,
        kind: b.kind,
        ...(b.kind === "text" ? { title: b.title, body: b.body } : {}),
        ...(b.kind === "qa" ? { title: b.question, qa: { question: b.question, answer: b.answer } } : {}),
        ...(b.kind === "website" ? { title: b.url, url: b.url } : {}),
      } as typeof K.$inferInsert)
      .returning();
    if (!row) return fail(c, 500, "not_saved");
    await index(row.id, row.revision);
    if (row.kind === "qa") await reachedStep(ctx.db, row.organizationId, "taught");
    return c.json({ source: row }, 201);
  });

  app.post("/knowledge/file", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const form = await c.req.parseBody().catch(() => null);
    const file = form?.file;
    if (!(file instanceof File)) return fail(c, 422, "file_required", "Choose a file.");
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const mimeType = fileTypes[ext];
    if (!mimeType) return fail(c, 415, "unsupported_file", "Use a PDF, Word (.docx), text file or photo.");
    if (file.size > MAX_FILE_BYTES) return fail(c, 413, "file_too_large", "Files can be up to 20 MB.");
    const { file: stored } = await storeFile(ctx.db, fileStorage(), {
      organizationId: c.var.access.orgId,
      bytes: new Uint8Array(await file.arrayBuffer()),
      mimeType,
      newId: () => newId("storedFile"),
      quota: "enforce",
    });
    const name = file.name.slice(0, 200);
    const [row] = await ctx.db
      .insert(K)
      .values({
        id: newId("knowledgeSource"),
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        createdByUserId: c.var.access.userId,
        kind: "file",
        title: name.replace(/\.[^.]+$/, ""),
        fileId: stored.id,
        fileName: name,
      })
      .returning();
    if (!row) return fail(c, 500, "not_saved");
    await index(row.id, row.revision);
    return c.json({ source: row }, 201);
  });

  app.patch("/knowledge/:id", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(
      c,
      z.object({
        title: z.string().trim().min(1).max(120).optional(),
        body: z.string().trim().min(1).max(50_000).optional(),
        question: z.string().trim().min(3).max(500).optional(),
        answer: z.string().trim().min(1).max(4000).optional(),
      }),
    );
    if ("error" in parsed) return parsed.error;
    const [cur] = await ctx.db
      .select()
      .from(K)
      .where(sourceIn(c, c.req.param("id")));
    if (!cur) return fail(c, 404, "not_found");
    const b = parsed.data;
    const qa =
      cur.kind === "qa"
        ? { question: b.question ?? cur.qa?.question ?? "", answer: b.answer ?? cur.qa?.answer ?? "" }
        : undefined;
    const [row] = await ctx.db
      .update(K)
      .set({
        ...(b.title ? { title: b.title } : {}),
        ...(cur.kind === "text" && b.body ? { body: b.body } : {}),
        ...(qa ? { qa, title: qa.question } : {}),
        status: "queued",
        revision: sql`${K.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(K.id, cur.id))
      .returning();
    if (!row) return fail(c, 404, "not_found");
    await index(row.id, row.revision);
    return c.json({ source: row });
  });

  app.post("/knowledge/:id/reindex", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const [row] = await ctx.db
      .update(K)
      .set({ status: "queued", error: null, revision: sql`${K.revision} + 1`, updatedAt: new Date() })
      .where(sourceIn(c, c.req.param("id")))
      .returning();
    if (!row) return fail(c, 404, "not_found");
    await index(row.id, row.revision);
    return c.json({ source: row });
  });

  app.delete("/knowledge/:id", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const [row] = await ctx.db
      .delete(K)
      .where(sourceIn(c, c.req.param("id")))
      .returning({ id: K.id });
    if (!row) return fail(c, 404, "not_found");
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------ gaps and usage

  const G = schema.aiGap;
  app.get("/gaps", async (c) => {
    const rows = await ctx.db
      .select({ id: G.id, question: G.question, conversationId: G.conversationId, createdAt: G.createdAt })
      .from(G)
      .where(
        and(eq(G.organizationId, c.var.access.orgId), eq(G.branchId, c.var.branchId), isNull(G.resolvedAt)),
      )
      .orderBy(desc(G.createdAt))
      .limit(200);
    return c.json({ gaps: rows });
  });

  app.post("/gaps/:id/answer", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(
      c,
      z.object({
        question: z.string().trim().min(3).max(500).optional(),
        answer: z.string().trim().min(1, "Write the answer").max(4000),
      }),
    );
    if ("error" in parsed) return parsed.error;
    const gapWhere = and(
      eq(G.id, c.req.param("id")),
      eq(G.organizationId, c.var.access.orgId),
      eq(G.branchId, c.var.branchId),
    );
    const [gap] = await ctx.db.select().from(G).where(gapWhere);
    if (!gap) return fail(c, 404, "not_found");
    const question = parsed.data.question ?? gap.question;
    const [source] = await ctx.db
      .insert(K)
      .values({
        id: newId("knowledgeSource"),
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        createdByUserId: c.var.access.userId,
        kind: "qa",
        title: question,
        qa: { question, answer: parsed.data.answer },
      })
      .returning();
    if (!source) return fail(c, 500, "not_saved");
    await ctx.db.update(G).set({ resolvedAt: new Date(), answerSourceId: source.id }).where(gapWhere);
    await index(source.id, source.revision);
    return c.json({ source }, 201);
  });

  app.post("/gaps/:id/dismiss", async (c) => {
    if (!(await canManage(c))) return fail(c, 403, "forbidden");
    await ctx.db
      .update(G)
      .set({ resolvedAt: new Date() })
      .where(
        and(
          eq(G.id, c.req.param("id")),
          eq(G.organizationId, c.var.access.orgId),
          eq(G.branchId, c.var.branchId),
        ),
      );
    return c.json({ ok: true });
  });

  app.get("/usage", async (c) => {
    if (!can(c.var.access, "usage.view")) return fail(c, 403, "forbidden");
    const orgId = c.var.access.orgId;
    const credits = await aiCredits(ctx.db, orgId, defaultMonthlyCredits);
    const U = schema.aiUsage;
    const [totals] = await ctx.db
      .select({
        costMicros: sum(U.costMicros),
        replies: sql<number>`count(*) filter (where ${U.kind} = 'reply' and ${U.credits} > 0)::int`,
        tries: sql<number>`count(*) filter (where ${U.kind} = 'try')::int`,
        voiceNotes: sql<number>`count(*) filter (where ${U.kind} = 'transcribe')::int`,
        voiceNoteCredits: sql<number>`coalesce(sum(${U.credits}) filter (where ${U.kind} = 'transcribe'), 0)::int`,
        photos: sql<number>`count(*) filter (where ${U.kind} = 'vision')::int`,
        photoCredits: sql<number>`coalesce(sum(${U.credits}) filter (where ${U.kind} = 'vision'), 0)::int`,
        voiceReplies: sql<number>`count(*) filter (where ${U.kind} = 'speech')::int`,
        voiceReplyCredits: sql<number>`coalesce(sum(${U.credits}) filter (where ${U.kind} = 'speech'), 0)::int`,
      })
      .from(U)
      .where(and(eq(U.organizationId, orgId), gte(U.createdAt, monthStart())));
    return c.json({
      credits,
      month: {
        costUsd: Number(totals?.costMicros ?? 0) / 1_000_000,
        replies: totals?.replies ?? 0,
        tries: totals?.tries ?? 0,
        voiceNotes: totals?.voiceNotes ?? 0,
        voiceNoteCredits: totals?.voiceNoteCredits ?? 0,
        photos: totals?.photos ?? 0,
        photoCredits: totals?.photoCredits ?? 0,
        voiceReplies: totals?.voiceReplies ?? 0,
        voiceReplyCredits: totals?.voiceReplyCredits ?? 0,
      },
    });
  });

  return app;
}
