import { messagePreview, showUsername } from "@relay/core";
import type { StarredMessage } from "@relay/core/inbox-types";
import { and, desc, eq, inArray, schema, sql } from "@relay/db";
import { Hono } from "hono";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, fail, requireOrg } from "../branches/access";
import { visibleTo } from "./access";

/*
 * Starred messages: each person's own, to find something again. Only in chats they can see: when a chat is
 * taken away from them, its stars are out of sight too.
 *   GET    /api/stars?branch=&chat=&before=   newest star first, a page at a time
 *   PUT    /api/stars/:messageId
 *   DELETE /api/stars/:messageId
 */

const PAGE = 50;
const s = schema.messageStar;
const m = schema.message;
const c = schema.conversation;

/** Which of these messages this person starred. */
export async function starredAmong(ctx: AppContext, userId: string, messageIds: string[]) {
  const rows = await ctx.db
    .select({ id: s.messageId })
    .from(s)
    .where(and(eq(s.userId, userId), inArray(s.messageId, messageIds)));
  return new Set(rows.map((r) => r.id));
}

export function starRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));

  app.get("/", async (ctx2) => {
    const access = ctx2.var.access;
    const chat = ctx2.req.query("chat");
    const before = ctx2.req.query("before");
    const rows = await ctx.db
      .select({
        id: m.id,
        starredAt: s.createdAt,
        sentAt: m.sentAt,
        type: m.type,
        content: m.content,
        direction: m.direction,
        userName: schema.user.name,
        agentName: schema.aiAgent.name,
        identityName: sql<
          string | null
        >`(select coalesce(i.profile_name, i.phone) from ${schema.contactIdentity} i
          where i.id = ${m.senderIdentityId})`,
        chatId: c.id,
        kind: c.kind,
        channelType: schema.channelAccount.type,
        groupSubject: schema.channelGroup.subject,
        contactName: schema.contact.name,
        profileName: schema.contactIdentity.profileName,
        phone: schema.contactIdentity.phone,
        username: schema.contactIdentity.username,
      })
      .from(s)
      .innerJoin(m, eq(m.id, s.messageId))
      .innerJoin(c, eq(c.id, m.conversationId))
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, c.channelAccountId))
      .leftJoin(schema.channelGroup, eq(schema.channelGroup.id, c.groupId))
      .leftJoin(schema.contact, eq(schema.contact.id, c.contactId))
      .leftJoin(schema.contactIdentity, eq(schema.contactIdentity.id, c.contactIdentityId))
      .leftJoin(schema.user, eq(schema.user.id, m.senderUserId))
      .leftJoin(
        schema.aiAgent,
        and(eq(m.senderType, "ai_agent"), eq(schema.aiAgent.id, sql`${m.content} ->> 'aiAgentId'`)),
      )
      .where(
        and(
          eq(s.userId, access.userId),
          visibleTo(access, ctx2.req.query("branch")),
          chat ? eq(c.id, chat) : undefined,
          before
            ? sql`(${s.createdAt}, ${s.messageId}) < (select x.created_at, x.message_id from ${s} x
                where x.user_id = ${access.userId} and x.message_id = ${before})`
            : undefined,
        ),
      )
      .orderBy(desc(s.createdAt), desc(s.messageId))
      .limit(PAGE + 1);
    const stars: StarredMessage[] = rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      starredAt: r.starredAt.toISOString(),
      sentAt: r.sentAt.toISOString(),
      preview: messagePreview(
        r.type,
        r.content as Record<string, unknown>,
        r.direction,
        r.direction === "inbound" ? r.identityName : (r.userName ?? r.agentName),
      ),
      chat: {
        id: r.chatId,
        kind: r.kind,
        channelType: r.channelType,
        title:
          r.kind === "group"
            ? (r.groupSubject ?? "Group chat")
            : (r.contactName ?? r.profileName ?? r.phone ?? showUsername(r.username) ?? "WhatsApp user"),
      },
    }));
    return ctx2.json({ stars, nextBefore: rows.length > PAGE ? (stars.at(-1)?.id ?? null) : null });
  });

  app.put("/:messageId", async (ctx2) => {
    const access = ctx2.var.access;
    const [message] = await ctx.db
      .select({ id: m.id })
      .from(m)
      .innerJoin(c, eq(c.id, m.conversationId))
      .where(and(eq(m.id, ctx2.req.param("messageId")), sql`${m.type} <> 'reaction'`, visibleTo(access)))
      .limit(1);
    if (!message) return fail(ctx2, 404, "not_found");
    await ctx.db.insert(s).values({ userId: access.userId, messageId: message.id }).onConflictDoNothing();
    return ctx2.json({ starred: true });
  });

  // Also for a message that's out of sight by now: it's their own star.
  app.delete("/:messageId", async (ctx2) => {
    await ctx.db
      .delete(s)
      .where(and(eq(s.userId, ctx2.var.access.userId), eq(s.messageId, ctx2.req.param("messageId"))));
    return ctx2.json({ starred: false });
  });

  return app;
}
