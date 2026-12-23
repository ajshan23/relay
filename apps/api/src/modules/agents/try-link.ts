import { aiConfigured } from "@relay/agent";
import { fileStorage, newId } from "@relay/core";
import { readTryLinkSecret, tryLimits, tryLinkDays, tryLinkSecret } from "@relay/core/try-link";
import { and, desc, eq, inArray, isNull, planOf, reachedStep, schema, sql } from "@relay/db";
import { reportError } from "@relay/errors";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { useUp, visitorOf } from "../../lib/limit";
import { fail } from "../branches/access";
import { parseBody } from "../branches/routes";
import type { BranchEnv } from "../contacts/shared";
import { tryTurn } from "./try-turn";

/*
 * Trying the agent on a phone, with no account. In the app, for people who may change the agent:
 *   GET    /api/agents/:id/link           the working link, if any
 *   POST   /api/agents/:id/link           makes one, or gives the one there is ({ renew: true }: a new one)
 *   DELETE /api/agents/:id/link           switches it off
 * For whoever has the link (the secret is always in the body, never in an address):
 *   POST   /api/try-link/open             { secret } → who they're talking to and what to ask
 *   POST   /api/try-link/turn             { secret, messages } → the answer
 *
 * A stranger gets the words a customer would and nothing else: not what was searched, not the business's
 * own tools, contacts or chats. Uses are counted per visitor, link and business; if they can't be
 * counted, strangers aren't answered.
 */

const L = schema.tryLink;
type LinkRow = typeof L.$inferSelect;

export function registerLinkRoutes(
  app: Hono<BranchEnv>,
  ctx: AppContext,
  deps: {
    canManage: (c: Context<BranchEnv>) => Promise<boolean>;
    agentIn: (c: Context<BranchEnv>, id: string) => unknown;
  },
) {
  const key = ctx.config.BETTER_AUTH_SECRET;
  const view = (row: LinkRow | null) =>
    row
      ? {
          secret: tryLinkSecret(key, row.id),
          expiresAt: row.expiresAt,
          openedAt: row.openedAt,
          turns: row.turns,
        }
      : null;

  async function working(agentId: string) {
    const [row] = await ctx.db
      .select()
      .from(L)
      .where(and(eq(L.agentId, agentId), isNull(L.revokedAt)))
      .limit(1);
    return row && row.expiresAt > new Date() ? row : null;
  }
  /** The agent in this branch, or the refusal to send. The link is a way in, so only managers see it. */
  async function agentFor(c: Context<BranchEnv>) {
    if (!(await deps.canManage(c))) return fail(c, 403, "forbidden");
    const [agent] = await ctx.db
      .select({ id: schema.aiAgent.id })
      .from(schema.aiAgent)
      .where(deps.agentIn(c, c.req.param("id") ?? "") as never);
    return agent ?? fail(c, 404, "not_found");
  }

  app.get("/:id/link", async (c) => {
    const agent = await agentFor(c);
    if (agent instanceof Response) return agent;
    return c.json({ link: view(await working(agent.id)) });
  });

  app.post("/:id/link", async (c) => {
    const agent = await agentFor(c);
    if (agent instanceof Response) return agent;
    const parsed = await parseBody(c, z.object({ renew: z.boolean().default(false) }));
    if ("error" in parsed) return parsed.error;
    const now = parsed.data.renew ? null : await working(agent.id);
    if (now) return c.json({ link: view(now) });
    const row = await ctx.db.transaction(async (tx) => {
      await tx
        .update(L)
        .set({ revokedAt: new Date() })
        .where(and(eq(L.agentId, agent.id), isNull(L.revokedAt)));
      const [made] = await tx
        .insert(L)
        .values({
          id: newId("tryLink"),
          organizationId: c.var.access.orgId,
          branchId: c.var.branchId,
          agentId: agent.id,
          expiresAt: new Date(Date.now() + tryLinkDays * 86_400_000),
          createdByUserId: c.var.access.userId,
        })
        // Two tabs at once: the other one's link is just as good.
        .onConflictDoNothing()
        .returning();
      return made ?? null;
    });
    return c.json({ link: view(row ?? (await working(agent.id))) }, row ? 201 : 200);
  });

  app.delete("/:id/link", async (c) => {
    const agent = await agentFor(c);
    if (agent instanceof Response) return agent;
    await ctx.db
      .update(L)
      .set({ revokedAt: new Date() })
      .where(and(eq(L.agentId, agent.id), isNull(L.revokedAt)));
    return c.json({ link: null });
  });
}

const secret = z.string().max(100);
const turnBody = z.object({
  secret,
  messages: z
    .array(
      z.object({
        from: z.enum(["customer", "agent"]),
        text: z.string().trim().min(1).max(4_000),
      }),
    )
    .min(1)
    .max(tryLimits.messages * 4),
});

export function tryLinkRoutes(ctx: AppContext) {
  const app = new Hono();
  // Answers are for this visitor alone.
  app.use(async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
  });

  /** The same words whether it never existed, ran out or was switched off: a guess learns nothing. */
  const gone = (c: Context) =>
    fail(c, 404, "link_gone", "This link has ended. Ask the person who sent it for a new one.");
  const busy = (c: Context) =>
    fail(c, 503, "try_later", "This can't answer right now. Try again in a few minutes.");

  async function find(value: string) {
    const id = readTryLinkSecret(ctx.config.BETTER_AUTH_SECRET, value);
    if (!id) return null;
    const [row] = await ctx.db
      .select({ link: L, agent: schema.aiAgent, business: schema.organization.name })
      .from(L)
      .innerJoin(schema.aiAgent, eq(schema.aiAgent.id, L.agentId))
      .innerJoin(schema.organization, eq(schema.organization.id, L.organizationId))
      .where(and(eq(L.id, id), isNull(L.revokedAt)))
      .limit(1);
    if (!row || row.link.expiresAt <= new Date()) return null;
    const plan = await planOf(ctx.db, row.link.organizationId);
    return plan.status === "expired" ? null : row;
  }

  app.post("/open", async (c) => {
    const parsed = await parseBody(c, z.object({ secret }));
    if ("error" in parsed) return gone(c);
    const room = await useUp(ctx, [{ key: `try-open:${visitorOf(c)}`, max: 60, seconds: 60 }]);
    if (room !== "ok") return busy(c);
    const row = await find(parsed.data.secret);
    if (!row) return gone(c);
    if (!row.link.openedAt) {
      await ctx.db.update(L).set({ openedAt: new Date() }).where(eq(L.id, row.link.id));
      await reachedStep(ctx.db, row.link.organizationId, "shared");
    }
    const [learned] = await ctx.db
      .select({ facts: schema.learnRun.facts })
      .from(schema.learnRun)
      .where(and(eq(schema.learnRun.branchId, row.link.branchId), eq(schema.learnRun.status, "ready")))
      .orderBy(desc(schema.learnRun.createdAt))
      .limit(1);
    return c.json({
      agentName: row.agent.name,
      businessName: row.business,
      handoffMessage: row.agent.handoff.message,
      questions: learned?.facts?.questions ?? [],
    });
  });

  app.post("/turn", async (c) => {
    const parsed = await parseBody(c, turnBody);
    if ("error" in parsed) return fail(c, 422, "invalid_input", "That message can't be sent.");
    const messages = parsed.data.messages.slice(-tryLimits.messages);
    const said = messages.at(-1);
    if (said?.from !== "customer" || said.text.length > tryLimits.chars)
      return fail(c, 422, "too_long", `Keep it under ${tryLimits.chars.toLocaleString("en")} letters.`);
    const row = await find(parsed.data.secret);
    if (!row) return gone(c);
    if (!aiConfigured(ctx.config)) return busy(c);
    const visitor = visitorOf(c);
    const day = 86_400;
    const room = await useUp(ctx, [
      { key: `try-visitor-m:${visitor}`, max: tryLimits.visitorMinute, seconds: 60 },
      { key: `try-visitor-d:${visitor}`, max: tryLimits.visitorDay, seconds: day },
      { key: `try-link:${row.link.id}`, max: tryLimits.linkDay, seconds: day },
      { key: `try-business:${row.link.organizationId}`, max: tryLimits.businessDay, seconds: day },
    ]);
    if (room === "unknown") return busy(c);
    if (room === "full")
      return fail(c, 429, "slow_down", "That's a lot of questions. Wait a little and try again.");
    try {
      const r = await tryTurn(ctx, row.agent, { messages }, true);
      await ctx.db
        .update(L)
        .set({ turns: sql`${L.turns} + 1` })
        .where(eq(L.id, row.link.id));
      return c.json(await forStranger(ctx, row.agent, r));
    } catch (err) {
      reportError(err, { area: "ai agent", orgId: row.link.organizationId, group: "try link" });
      return busy(c);
    }
  });

  return app;
}

/** What a customer would have received, and nothing about how it came to be. */
async function forStranger(
  ctx: AppContext,
  agent: typeof schema.aiAgent.$inferSelect,
  r: Awaited<ReturnType<typeof tryTurn>>,
) {
  const o = r.outcome;
  const text = "text" in o ? o.text : undefined;
  const outcome =
    o.kind === "reply"
      ? { kind: o.kind, text: o.text }
      : o.kind === "options"
        ? { kind: o.kind, text: o.text, options: o.options }
        : o.kind === "items"
          ? { kind: o.kind, text, itemIds: [], action: o.action }
          : o.kind === "media"
            ? { kind: o.kind, text, itemId: "" }
            : o.kind === "confirm"
              ? { kind: o.kind, text: o.text }
              : { kind: o.kind, text };
  return { outcome, cards: await withPhotos(ctx, agent, r.cards) };
}

/** Item cards with a small photo each, as an address that works without signing in. */
async function withPhotos(
  ctx: AppContext,
  agent: typeof schema.aiAgent.$inferSelect,
  cards: Awaited<ReturnType<typeof tryTurn>>["cards"],
) {
  const ids = cards.map((c) => c.primaryMediaId).filter((id): id is string => !!id);
  const M = schema.catalogMedia;
  const rows = ids.length
    ? await ctx.db
        .select({ id: M.id, previewKey: schema.storedFile.previewKey })
        .from(M)
        .innerJoin(schema.storedFile, eq(schema.storedFile.id, M.fileId))
        .where(and(inArray(M.id, ids), eq(M.branchId, agent.branchId)))
    : [];
  const storage = fileStorage();
  const photos = new Map<string, string>();
  await Promise.all(
    rows.map(async ({ id, previewKey }) => {
      if (!previewKey) return;
      const url = await storage
        .signedUrl(previewKey, { expiresIn: 3600, contentType: "image/webp", inline: true })
        .catch(() => null);
      if (url) photos.set(id, url);
    }),
  );
  return cards.map((c) => ({
    id: c.id,
    title: c.title,
    priceText: c.priceText,
    mediaCount: c.mediaCount,
    photo: photos.get(c.primaryMediaId ?? "") ?? null,
  }));
}
