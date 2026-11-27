import { messagePreview, type Publisher, publishInboxEvent } from "@relay/core";
import { and, type createDb, eq, inArray, lt, schema, sql } from "@relay/db";

type Db = ReturnType<typeof createDb>["db"];

/*
 * Calls whose end never reached us (a lost webhook, a browser closed mid-answer) are settled here
 * every minute, so a chat never says "Incoming voice call" forever: still ringing after two minutes is
 * missed, stuck connecting is failed, and a call "in progress" for four hours is ended.
 */
export function createCallSweep({ db, redis }: { db: Db; redis: Publisher }) {
  return async () => {
    const now = Date.now();
    const c = schema.call;
    const rules = [
      {
        from: ["ringing"] as const,
        to: "missed" as const,
        olderThan: new Date(now - 2 * 60_000),
        column: c.ringingAt,
      },
      {
        from: ["connecting"] as const,
        to: "failed" as const,
        olderThan: new Date(now - 2 * 60_000),
        column: c.updatedAt,
      },
      {
        from: ["active"] as const,
        to: "ended" as const,
        olderThan: new Date(now - 4 * 3_600_000),
        column: c.updatedAt,
      },
    ];
    let settled = 0;
    for (const rule of rules) {
      const rows = await db
        .update(c)
        .set({
          status: rule.to,
          offerSdp: null,
          endedAt: sql`coalesce(${c.endedAt}, now())`,
          updatedAt: new Date(),
        })
        .where(and(inArray(c.status, [...rule.from]), lt(rule.column, rule.olderThan)))
        .returning();
      for (const row of rows) {
        settled++;
        if (row.messageId) {
          const [msg] = await db
            .select({ content: schema.message.content, sentAt: schema.message.sentAt })
            .from(schema.message)
            .where(eq(schema.message.id, row.messageId))
            .limit(1);
          const content = { ...(msg?.content ?? {}), type: "call", status: row.status };
          await db.update(schema.message).set({ content }).where(eq(schema.message.id, row.messageId));
          if (msg)
            await db
              .update(schema.conversation)
              .set({ lastMessagePreview: messagePreview("call", content, row.direction) })
              .where(
                and(
                  eq(schema.conversation.id, row.conversationId),
                  sql`${schema.conversation.lastMessageAt} <= ${msg.sentAt.toISOString()}::timestamp`,
                ),
              );
          await publishInboxEvent(redis, row.organizationId, {
            type: "message.updated",
            conversationId: row.conversationId,
            branchId: row.branchId,
            messageId: row.messageId,
          });
        }
        await publishInboxEvent(redis, row.organizationId, {
          type: "call.updated",
          conversationId: row.conversationId,
          branchId: row.branchId,
          channelId: row.channelAccountId,
          callId: row.id,
          status: row.status,
          direction: row.direction,
        });
      }
    }
    return { settled };
  };
}
