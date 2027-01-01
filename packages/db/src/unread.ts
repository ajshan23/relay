import { type Access, canSeeChat } from "@relay/core/permissions";
import { and, eq, sql } from "drizzle-orm";
import { chatState } from "./chat-state";
import type { createDb } from "./client";
import * as schema from "./schema";

type Db = ReturnType<typeof createDb>["db"];

/** Nobody reads a bigger number on an app's icon. */
const MOST = 300;

/**
 * How many open chats have something this person hasn't read, over all their branches: the number on the phone
 * app's icon. Leaves out the branches that phone muted.
 */
export async function countUnreadChats(
  db: Db,
  access: Access,
  mutedBranchIds: string[] = [],
): Promise<number> {
  const c = schema.conversation;
  const r = schema.conversationRead;
  const rows = await db
    .select({ branchId: c.branchId, channelId: c.channelAccountId, assignedUserId: c.assignedUserId })
    .from(c)
    .leftJoin(r, and(eq(r.conversationId, c.id), eq(r.userId, access.userId)))
    .where(
      and(
        eq(c.organizationId, access.orgId),
        eq(c.status, "open"),
        sql`(${c.snoozedUntil} is null or ${c.snoozedUntil} <= (now() at time zone 'utc'))`,
        sql`${c.unreadAt} > coalesce(${r.lastReadAt}, '-infinity'::timestamp)`,
      ),
    )
    .limit(MOST);
  return rows.filter((x) => canSeeChat(access, x) && !(x.branchId && mutedBranchIds.includes(x.branchId)))
    .length;
}

/** How many customers of a branch wait for a person, in the chats this one sees: what Today counts. */
export async function countWaiting(db: Db, access: Access, branchId: string): Promise<number> {
  const c = schema.conversation;
  const rows = await db
    .select({ branchId: c.branchId, channelId: c.channelAccountId, assignedUserId: c.assignedUserId })
    .from(c)
    .where(
      and(
        eq(c.organizationId, access.orgId),
        eq(c.branchId, branchId),
        eq(c.status, "open"),
        sql`${chatState.aiState} = 'needs_you'`,
      ),
    )
    .limit(MOST);
  return rows.filter((x) => canSeeChat(access, x)).length;
}
