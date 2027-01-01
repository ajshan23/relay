import { messagePreview, publishInboxEvent, showUsername } from "@relay/core";
import type { StarredMessage } from "@relay/core/inbox-types";
import { and, desc, eq, ne, schema, sql } from "@relay/db";
import { type Context, Hono } from "hono";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, can, fail, requireOrg } from "../branches/access";
import { visibleTo } from "./access";

/*
 * Starred messages, to find something again. A star is the team's: whoever sees the chat sees it, and whoever
 * may write notes there can set it or take it away.
 *   GET    /api/stars?branch=&chat=&before=   newest message first, a page at a time
 *   PUT    /api/stars/:messageId
 *   DELETE /api/stars/:messageId
 */

const PAGE = 50;
const m = schema.message;
const c = schema.conversation;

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
      .from(m)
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
          eq(m.organizationId, access.orgId),
          m.starred,
          visibleTo(access, ctx2.req.query("branch")),
          chat ? eq(c.id, chat) : undefined,
          before
            ? sql`(${m.sentAt}, ${m.id}) < (select x.sent_at, x.id from ${m} x where x.id = ${before})`
            : undefined,
        ),
      )
      .orderBy(desc(m.sentAt), desc(m.id))
      .limit(PAGE + 1);
    const stars: StarredMessage[] = rows.slice(0, PAGE).map((r) => ({
      id: r.id,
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

  const set = (starred: boolean) => async (ctx2: Context<AccessEnv, "/:messageId">) => {
    const access = ctx2.var.access;
    const messageId = ctx2.req.param("messageId");
    const [chat] = await ctx.db
      .select({ id: c.id, branchId: c.branchId, channelId: c.channelAccountId })
      .from(m)
      .innerJoin(c, eq(c.id, m.conversationId))
      .where(and(eq(m.id, messageId), ne(m.type, "reaction"), visibleTo(access)))
      .limit(1);
    if (!chat) return fail(ctx2, 404, "not_found");
    if (!can(access, "chats.notes", chat))
      return fail(ctx2, 403, "forbidden", "You can read this conversation but not star its messages.");
    await ctx.db.update(m).set({ starred }).where(eq(m.id, messageId));
    // The others see it at once.
    await publishInboxEvent(ctx.redis, access.orgId, {
      type: "message.updated",
      conversationId: chat.id,
      branchId: chat.branchId,
      messageId,
    });
    return ctx2.json({ starred });
  };
  app.put("/:messageId", set(true));
  app.delete("/:messageId", set(false));

  return app;
}
