import { newId, publishInboxEvent } from "@relay/core";
import type { AutomationRunLabels } from "@relay/core/automations";
import { AttachmentTaken, and, asc, type createDb, eq, insertOutboundMessage, schema, sql } from "@relay/db";
import { reportError } from "@relay/errors";
import type { Kairos } from "@relay/kairos";
import type { TellPhones } from "../push/news";

/*
 * Sends the replies people wrote for later (planned_message), a few seconds after their time at most. Checked
 * once more first: the customer may have written, WhatsApp's 24 hours may be over, or the number may be gone.
 * What can't go stays in the chat and says why, and its writer's phone hears about it.
 */

type Db = ReturnType<typeof createDb>["db"];
type Plan = typeof schema.plannedMessage.$inferSelect;

/** Taken and not finished for this long: the worker stopped in between. */
const LOST = "5 minutes";
const AT_ONCE = 100;
const finished = new Set(["completed", "failed", "cancelled"]);

export function createPlannedSender({
  db,
  redis,
  outbox,
  outboxJobOptions,
  kairos,
  tellPhones,
}: {
  db: Db;
  redis: Parameters<typeof publishInboxEvent>[0];
  outbox: { add(name: string, data: unknown, opts?: object): Promise<unknown> };
  outboxJobOptions: Record<string, unknown>;
  kairos: Pick<Kairos, "getRun" | "cancel">;
  tellPhones: TellPhones;
}) {
  const P = schema.plannedMessage;
  const C = schema.conversation;

  /** Why it can't go now, or null. */
  async function problem(plan: Plan) {
    const [row] = await db
      .select({
        chat: C,
        channelStatus: schema.channelAccount.status,
        channel: schema.channelAccount.displayName,
      })
      .from(C)
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, C.channelAccountId))
      .where(eq(C.id, plan.conversationId))
      .limit(1);
    const [writer] = await db
      .select({ name: schema.user.name })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(
        and(eq(schema.member.userId, plan.userId), eq(schema.member.organizationId, plan.organizationId)),
      )
      .limit(1);
    if (!row) return { reason: "The chat isn't here any more." };
    const { chat } = row;
    if (!writer) return { chat, reason: "Whoever wrote it isn't in your team any more." };
    if (row.channelStatus !== "active") return { chat, reason: `${row.channel} isn't connected right now.` };
    if (plan.onlyIfSilent && chat.lastInboundAt && chat.lastInboundAt > plan.createdAt)
      return { chat, reason: "They wrote first, so this stayed here." };
    const anytime = plan.type === "template" || plan.type === "email";
    if (!anytime && (!chat.windowExpiresAt || chat.windowExpiresAt <= new Date()))
      return { chat, reason: "WhatsApp's 24 hours were over. Only a template can be sent now." };
    return { chat, writer, reason: null };
  }

  const announce = (plan: Plan, branchId: string | null) =>
    publishInboxEvent(redis, plan.organizationId, {
      type: "conversation.updated",
      conversationId: plan.conversationId,
      branchId,
    });

  async function keep(plan: Plan, reason: string, branchId: string | null) {
    await db.update(P).set({ status: "failed", reason, updatedAt: new Date() }).where(eq(P.id, plan.id));
    await announce(plan, branchId);
    await tellPhones({
      organizationId: plan.organizationId,
      conversationId: plan.conversationId,
      messageId: null,
      why: "not_sent",
      userId: plan.userId,
      reason,
    });
  }

  /** A person replied: the automation in charge steps aside, as when they reply themselves. */
  async function stepAside(chat: typeof C.$inferSelect) {
    const runId = chat.automationRunId;
    if (!runId) return;
    const run = (await kairos.getRun(runId))?.run;
    const labels = (run?.labels ?? {}) as Partial<AutomationRunLabels>;
    if (run && !finished.has(run.status) && labels.stopOnAgentReply === false) return;
    await kairos.cancel(runId);
    await db
      .update(C)
      .set({ automationRunId: null, aiAgentId: null, updatedAt: new Date() })
      .where(and(eq(C.id, chat.id), eq(C.automationRunId, runId)));
  }

  async function send(plan: Plan) {
    const p = await problem(plan);
    if (p.reason !== null) return keep(plan, p.reason, p.chat?.branchId ?? null);
    const id = newId("message");
    try {
      // Together: it's either still planned or a message, never both and never neither.
      await db.transaction(async (tx) => {
        await insertOutboundMessage(tx as unknown as Db, {
          id,
          conversation: p.chat,
          type: plan.type,
          content: plan.content,
          senderType: "user",
          senderUserId: plan.userId,
          senderName: p.writer.name,
          replyToMessageId: plan.replyToMessageId,
          attachmentIds: plan.attachmentIds,
        });
        await tx.delete(P).where(eq(P.id, plan.id));
      });
    } catch (err) {
      if (err instanceof AttachmentTaken)
        return keep(plan, "Its file isn't here any more, or was sent already.", p.chat.branchId);
      throw err;
    }
    await outbox.add("send", { messageId: id }, { jobId: id, ...outboxJobOptions });
    await stepAside(p.chat).catch((err) =>
      reportError(err, {
        area: "planned messages",
        orgId: plan.organizationId,
        group: "automation not stopped",
      }),
    );
    await announce(plan, p.chat.branchId);
  }

  return async function sendPlanned(): Promise<number> {
    // Claimed first, so several workers never send one twice. The oldest go first, in the order they were written.
    const due = (await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: P.id })
        .from(P)
        .where(
          sql`(${P.status} = 'planned' and ${P.sendAt} <= now())
            or (${P.status} = 'sending' and ${P.updatedAt} < (now() at time zone 'utc') - ${LOST}::interval)`,
        )
        .orderBy(asc(P.sendAt), asc(P.createdAt))
        .limit(AT_ONCE)
        .for("update", { skipLocked: true });
      if (!rows.length) return [];
      return tx
        .update(P)
        .set({ status: "sending", updatedAt: new Date() })
        .where(
          sql`${P.id} in (${sql.join(
            rows.map((r) => sql`${r.id}`),
            sql`, `,
          )})`,
        )
        .returning();
    })) as Plan[];
    due.sort(
      (a, b) => a.sendAt.getTime() - b.sendAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime(),
    );
    for (const plan of due)
      await send(plan).catch((err) =>
        // It stays taken and is tried again a few minutes later.
        reportError(err, { area: "planned messages", orgId: plan.organizationId, ids: { planId: plan.id } }),
      );
    return due.length;
  };
}
