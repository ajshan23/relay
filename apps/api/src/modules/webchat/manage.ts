import { encryptSecret, newId } from "@relay/core";
import { webchatDefaults, webchatLimits, webchatPatch } from "@relay/core/webchat";
import { newWebchatKey } from "@relay/core/webchat-token";
import { and, count, desc, eq, ne, schema, sql } from "@relay/db";
import { type Context, Hono } from "hono";
import type { z } from "zod";
import type { AppContext } from "../../context";
import { type AccessEnv, can, fail } from "../branches/access";
import { type BranchEnv, requireBranch } from "../contacts/shared";

/*
 * Settings → Channels → website chats (mounted at /api/channels/website).
 *   POST  /            adds one to the branch: { name, sites }
 *   PATCH /:id         its looks, websites and questions
 *   POST  /:id/on      switches one that was disconnected back on, with the same code
 */

const ca = schema.channelAccount;

/** The settings a person sent, or the answer saying what's wrong in words for the screen. */
async function read(c: Context, body: z.ZodType<z.output<typeof webchatPatch>>) {
  const parsed = body.safeParse(await c.req.json().catch(() => null));
  if (parsed.success) return { data: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    error: c.json(
      {
        error: "invalid_input",
        field: String(issue?.path[0] ?? ""),
        message: issue?.message ?? "Check this.",
      },
      422,
    ),
  };
}

export function websiteChannelRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv & BranchEnv>();
  const refused = (c: Context) => fail(c, 403, "forbidden", "You don't have access to change channels.");

  async function find(orgId: string, id: string) {
    const [row] = await ctx.db
      .select()
      .from(ca)
      .where(and(eq(ca.id, id), eq(ca.organizationId, orgId), eq(ca.type, "webchat")))
      .limit(1);
    return row ?? null;
  }

  /** The answer when the business has as many as it may, else null. */
  async function noRoom(c: Context, orgId: string) {
    const [n] = await ctx.db
      .select({ n: count() })
      .from(ca)
      .where(and(eq(ca.organizationId, orgId), eq(ca.type, "webchat"), ne(ca.status, "disconnected")));
    return Number(n?.n ?? 0) >= webchatLimits.perBusiness
      ? fail(c, 409, "too_many", `You can have up to ${webchatLimits.perBusiness} website chats.`)
      : null;
  }

  app.post("/", requireBranch(ctx), async (c) => {
    const { orgId } = c.var.access;
    if (!can(c.var.access, "numbers.manage")) return refused(c);
    const key = ctx.config.CHANNEL_SECRET_KEY;
    if (!key) return fail(c, 503, "not_configured", "CHANNEL_SECRET_KEY is not set on the server.");
    const body = await read(c, webchatPatch);
    if (body.error) return body.error;
    const { name, sites, ...looks } = body.data;
    if (!name) return fail(c, 422, "invalid_input", "Give the chat a name.");
    if (!sites?.length) return fail(c, 422, "invalid_input", "Add the website the chat goes on.");
    const full = await noRoom(c, orgId);
    if (full) return full;
    const [channel] = await ctx.db
      .insert(ca)
      .values({
        id: newId("channelAccount"),
        organizationId: orgId,
        type: "webchat",
        provider: "relay",
        externalId: newWebchatKey(),
        displayName: name,
        displayPhone: sites[0] as string,
        status: "active",
        credentials: encryptSecret({}, key),
        providerMeta: {
          ...webchatDefaults,
          questions: await likelyQuestions(c.var.branchId),
          ...looks,
          sites,
        },
        branchId: c.var.branchId,
      })
      .returning();
    return c.json({ channel: publicChannel(channel as typeof ca.$inferSelect) }, 201);
  });

  /** What Mira found customers of this business would ask, when she read its website. */
  async function likelyQuestions(branchId: string) {
    const L = schema.learnRun;
    const [run] = await ctx.db
      .select({ facts: L.facts })
      .from(L)
      .where(and(eq(L.branchId, branchId), eq(L.status, "ready")))
      .orderBy(desc(L.createdAt))
      .limit(1);
    return (run?.facts?.questions ?? []).filter((q) => q.length <= 80).slice(0, 3);
  }

  app.patch("/:id", async (c) => {
    if (!can(c.var.access, "numbers.manage")) return refused(c);
    const body = await read(c, webchatPatch);
    if (body.error) return body.error;
    const account = await find(c.var.access.orgId, c.req.param("id"));
    if (!account) return fail(c, 404, "not_found");
    const { name, ...looks } = body.data;
    const [row] = await ctx.db
      .update(ca)
      .set({
        ...(name ? { displayName: name } : {}),
        ...(looks.sites ? { displayPhone: looks.sites[0] as string } : {}),
        providerMeta: sql`${ca.providerMeta} || ${JSON.stringify(looks)}::jsonb`,
        updatedAt: new Date(),
      } as never)
      .where(eq(ca.id, account.id))
      .returning();
    return c.json({ channel: publicChannel(row as typeof ca.$inferSelect) });
  });

  app.post("/:id/on", async (c) => {
    if (!can(c.var.access, "numbers.manage")) return refused(c);
    const account = await find(c.var.access.orgId, c.req.param("id"));
    if (!account) return fail(c, 404, "not_found");
    if (account.status !== "active") {
      const full = await noRoom(c, c.var.access.orgId);
      if (full) return full;
    }
    const [row] = await ctx.db
      .update(ca)
      .set({ status: "active", statusReason: null, updatedAt: new Date() })
      .where(eq(ca.id, account.id))
      .returning();
    return c.json({ channel: publicChannel(row as typeof ca.$inferSelect) });
  });

  return app;
}

function publicChannel(ch: typeof schema.channelAccount.$inferSelect) {
  const { credentials: _, organizationId: __, ...rest } = ch;
  return { ...rest, branchIds: [ch.branchId], canShowRead: true, canCall: false };
}
