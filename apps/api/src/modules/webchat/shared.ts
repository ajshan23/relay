import { readWebchatToken, webchatKeyPattern } from "@relay/core/webchat-token";
import { and, eq, schema } from "@relay/db";
import type { Context } from "hono";
import type { AppContext } from "../../context";

/** One website chat, and one visitor of it. Used by the API and by the live updates process. */

export type WebchatAccount = typeof schema.channelAccount.$inferSelect;

/** Every page view of a customer's website asks for its chat, so the answer is kept for a moment. */
const KEEP_MS = 10_000;

export function createWebchatLookup(ctx: AppContext) {
  const kept = new Map<string, { until: number; row: Promise<WebchatAccount | null> }>();

  async function load(key: string) {
    const ca = schema.channelAccount;
    const [row] = await ctx.db
      .select()
      .from(ca)
      .where(and(eq(ca.type, "webchat"), eq(ca.externalId, key), eq(ca.status, "active")))
      .limit(1);
    return row ?? null;
  }

  return {
    /** The website chat with this key, when it's switched on. */
    account(key: string | undefined): Promise<WebchatAccount | null> {
      if (!key || !webchatKeyPattern.test(key)) return Promise.resolve(null);
      const hit = kept.get(key);
      if (hit && hit.until > Date.now()) return hit.row;
      const row = load(key);
      row.catch(() => kept.delete(key));
      if (kept.size > 5_000) kept.clear();
      kept.set(key, { until: Date.now() + KEEP_MS, row });
      return row;
    },
    /** Who is asking: `X-Relay-Chat` names the chat and the bearer token the visitor. */
    async visitor(c: Context): Promise<{ account: WebchatAccount; visitorId: string } | null> {
      const key = c.req.header("x-relay-chat");
      const token = c.req.header("authorization")?.replace(/^Bearer /i, "") ?? "";
      const visitorId = key ? readWebchatToken(ctx.config.BETTER_AUTH_SECRET, key, token) : null;
      const account = visitorId ? await this.account(key) : null;
      return account && visitorId ? { account, visitorId } : null;
    },
  };
}
export type WebchatLookup = ReturnType<typeof createWebchatLookup>;

/** The visitor's chat, once they've written. */
export async function visitorChat(ctx: AppContext, account: WebchatAccount, visitorId: string) {
  const ci = schema.contactIdentity;
  const cv = schema.conversation;
  const [row] = await ctx.db
    .select({ chat: cv })
    .from(ci)
    .innerJoin(cv, and(eq(cv.contactIdentityId, ci.id), eq(cv.channelAccountId, account.id)))
    .where(
      and(
        eq(ci.organizationId, account.organizationId),
        eq(ci.branchId, account.branchId),
        eq(ci.channelType, "webchat"),
        eq(ci.scope, account.externalId),
        eq(ci.externalId, visitorId),
      ),
    )
    .limit(1);
  return row?.chat ?? null;
}
