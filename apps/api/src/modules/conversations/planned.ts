import { newId } from "@relay/core";
import { messagePreview } from "@relay/core/inbox";
import type { PlannedMessage } from "@relay/core/inbox-types";
import { and, asc, eq, schema, sql } from "@relay/db";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { type AccessEnv, fail } from "../branches/access";
import { parseBody } from "../branches/routes";
import { type Conversation, canWork, findConversation } from "./access";
import { composeEmail, emailBody } from "./email";
import { composeReply, sendBody } from "./reply";

/*
 * Replies written to go out later, for whoever may reply in the chat. They are checked as if they went at that
 * time; the worker checks again when it is (apps/worker/src/planned).
 *   GET    /api/conversations/:id/planned
 *   POST   /api/conversations/:id/planned        { sendAt, onlyIfSilent?, reply } or, by email, { sendAt, email }
 *   PATCH  /api/conversations/:id/planned/:plan  { sendAt } another time (also for one that failed), { now: true }
 *   DELETE /api/conversations/:id/planned/:plan
 */

const MOST = 50;
const YEAR_MS = 366 * 86_400_000;
const P = schema.plannedMessage;

const sendAt = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const planBody = z
  .object({
    sendAt,
    onlyIfSilent: z.boolean().optional(),
    reply: sendBody.optional(),
    email: emailBody.optional(),
  })
  .refine((b) => !!b.reply !== !!b.email, { message: "Write a message" });
const changeBody = z.union([z.object({ sendAt }), z.object({ now: z.literal(true) })]);

const TOO_LATE =
  "WhatsApp only takes messages until 24 hours after the customer last wrote. Pick an earlier time, or plan a template.";

export function registerPlannedRoutes(
  app: Hono<AccessEnv>,
  ctx: AppContext,
  announce: (c: Conversation) => Promise<unknown>,
) {
  /** The chat, when the caller may reply in it. */
  async function chatOf(c: Context<AccessEnv>) {
    const conversation = await findConversation(ctx, c.var.access, c.req.param("id") ?? "");
    if (!conversation) return { error: fail(c, 404, "not_found") };
    if (!(await canWork(ctx, c.var.access, conversation)))
      return { error: fail(c, 403, "forbidden", "You can't reply in this conversation.") };
    return { conversation };
  }
  const badTime = (at: Date) =>
    at.getTime() < Date.now() - 60_000
      ? "That time is over already."
      : at.getTime() > Date.now() + YEAR_MS
        ? "That's more than a year away."
        : null;

  app.get("/:id/planned", async (c) => {
    const r = await chatOf(c);
    if (r.error) return r.error;
    const rows = await ctx.db
      .select({ plan: P, userName: schema.user.name })
      .from(P)
      .innerJoin(schema.user, eq(schema.user.id, P.userId))
      .where(eq(P.conversationId, r.conversation.id))
      .orderBy(asc(P.sendAt), asc(P.createdAt));
    const planned: PlannedMessage[] = rows.map(({ plan, userName }) => ({
      id: plan.id,
      sendAt: plan.sendAt.toISOString(),
      onlyIfSilent: plan.onlyIfSilent,
      status: plan.status === "failed" ? "failed" : "planned",
      reason: plan.reason,
      template: plan.type === "template",
      preview: messagePreview(plan.type, plan.content, "outbound"),
      by: { id: plan.userId, name: userName },
    }));
    return c.json({ planned });
  });

  app.post("/:id/planned", async (c) => {
    const parsed = await parseBody(c, planBody);
    if ("error" in parsed) return parsed.error;
    const r = await chatOf(c);
    if (r.error) return r.error;
    const { conversation } = r;
    const b = parsed.data;
    const wrong = badTime(b.sendAt);
    if (wrong) return fail(c, 422, "bad_time", wrong);
    const [row] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(P)
      .where(eq(P.conversationId, conversation.id));
    if ((row?.n ?? 0) >= MOST)
      return fail(c, 422, "too_many", `A chat can have up to ${MOST} planned messages.`);

    let made: {
      type: string;
      content: Record<string, unknown>;
      attachmentIds: string[];
      replyTo: string | null;
    };
    if (b.email) {
      const [account] = await ctx.db
        .select()
        .from(schema.channelAccount)
        .where(eq(schema.channelAccount.id, conversation.channelAccountId))
        .limit(1);
      if (account?.type !== "email") return fail(c, 422, "not_email", "This conversation isn't on email.");
      const composed = await composeEmail(ctx, conversation, account, b.email);
      if (!composed.ok) return fail(c, 422, composed.code, composed.message);
      made = { type: "email", content: composed.content, attachmentIds: composed.uploads, replyTo: null };
    } else {
      const composed = await composeReply(ctx, conversation, b.reply ?? {}, b.sendAt);
      if (!composed.ok)
        return fail(
          c,
          composed.status,
          composed.code,
          composed.code === "window_closed" ? TOO_LATE : composed.message,
        );
      made = { ...composed, replyTo: composed.replyToMessageId };
    }
    const id = newId("plannedMessage");
    await ctx.db.insert(P).values({
      id,
      organizationId: conversation.organizationId,
      conversationId: conversation.id,
      userId: c.var.access.userId,
      sendAt: b.sendAt,
      onlyIfSilent: !!b.onlyIfSilent,
      type: made.type,
      content: made.content,
      attachmentIds: made.attachmentIds,
      replyToMessageId: made.replyTo,
    });
    await announce(conversation);
    return c.json({ id }, 201);
  });

  const one = (conversationId: string, id: string) =>
    and(eq(P.id, id), eq(P.conversationId, conversationId), sql`${P.status} <> 'sending'`);

  app.patch("/:id/planned/:plan", async (c) => {
    const parsed = await parseBody(c, changeBody);
    if ("error" in parsed) return parsed.error;
    const r = await chatOf(c);
    if (r.error) return r.error;
    const { conversation } = r;
    const now = "now" in parsed.data;
    const at = "now" in parsed.data ? new Date() : parsed.data.sendAt;
    const wrong = badTime(at);
    if (wrong) return fail(c, 422, "bad_time", wrong);
    const where = one(conversation.id, c.req.param("plan"));
    const [plan] = await ctx.db.select().from(P).where(where).limit(1);
    if (!plan) return fail(c, 404, "not_found", "It has gone already, or somebody took it away.");
    if (
      plan.type !== "template" &&
      plan.type !== "email" &&
      (!conversation.windowExpiresAt || conversation.windowExpiresAt <= at)
    )
      return fail(c, 409, "window_closed", TOO_LATE);
    await ctx.db
      .update(P)
      .set({
        sendAt: at,
        status: "planned",
        reason: null,
        // Sending it now, or again after a no, is somebody's own choice.
        ...(now || plan.status === "failed" ? { onlyIfSilent: false } : {}),
        updatedAt: new Date(),
      })
      .where(where);
    if (now)
      await enqueue(ctx.queues.planned, "tick", {}, { jobId: `now_${plan.id}_${Date.now()}`, attempts: 1 });
    await announce(conversation);
    return c.json({ ok: true });
  });

  app.delete("/:id/planned/:plan", async (c) => {
    const r = await chatOf(c);
    if (r.error) return r.error;
    const gone = await ctx.db
      .delete(P)
      .where(one(r.conversation.id, c.req.param("plan")))
      .returning({ id: P.id });
    if (!gone.length) return fail(c, 404, "not_found", "It has gone already, or somebody took it away.");
    await announce(r.conversation);
    return c.body(null, 204);
  });
}
