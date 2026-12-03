import { createHash, randomBytes } from "node:crypto";
import { newId } from "@relay/core";
import { and, desc, eq, isNull, schema, sql } from "@relay/db";
import { Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, can, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";

/*
 * Settings → Developers: API keys for Relay's Meta-compatible API (see graph.ts). One key belongs to one
 * WhatsApp number. The key is shown once when it's made; Relay keeps only its sha256.
 *   GET    /api/developers/keys        every key in the company, newest first
 *   POST   /api/developers/keys        { channelAccountId, name } → { key, secret }
 *   DELETE /api/developers/keys/:id    revoke (stops working at once; the row stays)
 * Company-wide: needs developers.manage on a grant that covers everything.
 */

const KEY_PREFIX = "rly_live_";
const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** A new key: "rly_live_" and 40 random letters and digits (about 238 bits). */
export function makeApiKey() {
  const bytes = randomBytes(40);
  let body = "";
  for (const b of bytes) body += alphabet[b % alphabet.length];
  return `${KEY_PREFIX}${body}`;
}

export const hashApiKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** What people see of a key after it's made: "rly_live_Ab3x…". */
export const keyPrefix = (key: string) => key.slice(0, KEY_PREFIX.length + 4);

export function developerKeyRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));
  app.use(async (c, next) => {
    if (!can(c.var.access, "developers.manage"))
      return fail(c, 403, "forbidden", "Only people who can manage API keys can see this.");
    await next();
  });

  const k = schema.apiKey;
  const ca = schema.channelAccount;

  app.get("/", async (c) => {
    const rows = await ctx.db
      .select({
        id: k.id,
        name: k.name,
        prefix: k.prefix,
        createdAt: k.createdAt,
        lastUsedAt: k.lastUsedAt,
        revokedAt: k.revokedAt,
        createdBy: schema.user.name,
        channelAccountId: ca.id,
        channelName: ca.displayName,
        channelPhone: ca.displayPhone,
        phoneNumberId: ca.externalId,
        wabaId: sql<string | null>`${ca.providerMeta} ->> 'wabaId'`,
        channelStatus: ca.status,
      })
      .from(k)
      .innerJoin(ca, eq(ca.id, k.channelAccountId))
      .leftJoin(schema.user, eq(schema.user.id, k.createdByUserId))
      .where(eq(k.organizationId, c.var.access.orgId))
      .orderBy(sql`${k.revokedAt} is not null`, desc(k.createdAt));
    return c.json({ keys: rows, baseUrl: `${ctx.config.WEB_URL.replace(/\/$/, "")}/api/graph` });
  });

  app.post("/", async (c) => {
    const parsed = await parseBody(
      c,
      z.object({
        channelAccountId: z.string().min(1, "Pick a WhatsApp number"),
        name: z.string().trim().min(1, "Give the key a name").max(80),
      }),
    );
    if ("error" in parsed) return parsed.error;
    const [channel] = await ctx.db
      .select()
      .from(ca)
      .where(and(eq(ca.id, parsed.data.channelAccountId), eq(ca.organizationId, c.var.access.orgId)))
      .limit(1);
    if (!channel) return fail(c, 404, "channel_not_found", "That number isn't connected.");
    if (channel.type !== "whatsapp")
      return fail(c, 422, "not_supported", "API keys work with WhatsApp numbers for now.");
    const secret = makeApiKey();
    const id = newId("apiKey");
    await ctx.db.insert(k).values({
      id,
      organizationId: c.var.access.orgId,
      branchId: channel.branchId,
      channelAccountId: channel.id,
      name: parsed.data.name,
      prefix: keyPrefix(secret),
      hash: hashApiKey(secret),
      createdByUserId: c.var.access.userId,
    });
    return c.json({ key: { id, name: parsed.data.name, prefix: keyPrefix(secret) }, secret }, 201);
  });

  app.delete("/:id", async (c) => {
    const revoked = await ctx.db
      .update(k)
      .set({ revokedAt: new Date() })
      .where(and(eq(k.id, c.req.param("id")), eq(k.organizationId, c.var.access.orgId), isNull(k.revokedAt)))
      .returning({ id: k.id });
    if (!revoked.length) return fail(c, 404, "not_found");
    return c.body(null, 204);
  });

  return app;
}
