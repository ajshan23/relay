import { answerCall, GraphError, GraphUncertainError, rejectCall, terminateCall } from "@relay/channels";
import { type CallStatus, messagePreview, publishInboxEvent } from "@relay/core";
import { canSeeChat } from "@relay/core/permissions";
import { and, desc, eq, gt, inArray, or, schema, sql } from "@relay/db";
import { Hono } from "hono";
import { z } from "zod";
import { accountRef, metaGraph } from "../../channels";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, can, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";

/*
 * Voice calls (WhatsApp Calling). A customer's call rings in the browser of everyone who can reply in
 * that chat; the first to answer gets it. The browser makes the WebRTC answer (SDP) and these routes
 * hand it to Meta; the audio then flows between that browser and Meta, never through Relay.
 */

type Call = typeof schema.call.$inferSelect;
type Access = AccessEnv["Variables"]["access"];

/** A customer's call can only be picked up for about a minute after it started ringing. */
const RING_MS = 60_000;

export function callRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));

  /** The call with its chat, if the caller may answer calls in that chat. */
  async function load(access: Access, id: string) {
    const [row] = await ctx.db
      .select({ call: schema.call, conversation: schema.conversation })
      .from(schema.call)
      .innerJoin(schema.conversation, eq(schema.conversation.id, schema.call.conversationId))
      .where(and(eq(schema.call.id, id), eq(schema.call.organizationId, access.orgId)))
      .limit(1);
    if (!row) return null;
    const place = { branchId: row.conversation.branchId, channelId: row.conversation.channelAccountId };
    const chat = { ...place, assignedUserId: row.conversation.assignedUserId };
    if (!canSeeChat(access, chat) || !can(access, "chats.reply", place)) return null;
    return row.call;
  }

  /** What the browser shows about a call: who is calling, on which number. */
  async function describe(calls: Call[], withOffer: boolean) {
    if (!calls.length) return [];
    const rows = await ctx.db
      .select({
        id: schema.call.id,
        contactName: schema.contact.name,
        contactPhone: schema.contact.phone,
        profileName: schema.contactIdentity.profileName,
        username: schema.contactIdentity.username,
        channelName: schema.channelAccount.displayName,
        answeredByName: schema.user.name,
      })
      .from(schema.call)
      .innerJoin(schema.conversation, eq(schema.conversation.id, schema.call.conversationId))
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.call.channelAccountId))
      .leftJoin(schema.contact, eq(schema.contact.id, schema.call.contactId))
      .leftJoin(schema.contactIdentity, eq(schema.contactIdentity.id, schema.conversation.contactIdentityId))
      .leftJoin(schema.user, eq(schema.user.id, schema.call.answeredByUserId))
      .where(
        inArray(
          schema.call.id,
          calls.map((c) => c.id),
        ),
      );
    const byId = new Map(rows.map((r) => [r.id, r]));
    return calls.map((c) => {
      const r = byId.get(c.id);
      return {
        id: c.id,
        conversationId: c.conversationId,
        channelId: c.channelAccountId,
        branchId: c.branchId,
        direction: c.direction,
        status: c.status,
        ringingAt: c.ringingAt,
        answeredAt: c.answeredAt,
        answeredBy: c.answeredByUserId ? { id: c.answeredByUserId, name: r?.answeredByName ?? null } : null,
        endedAt: c.endedAt,
        durationSec: c.durationSec,
        contactName:
          r?.contactName ??
          r?.profileName ??
          (r?.username ? `@${r.username}` : null) ??
          r?.contactPhone ??
          "Customer",
        contactPhone: r?.contactPhone ?? null,
        channelName: r?.channelName ?? null,
        ...(withOffer && c.status === "ringing" ? { offerSdp: c.offerSdp } : {}),
      };
    });
  }

  /** Writes the call's state into its chat entry and tells open inboxes. */
  async function settle(call: Call, extra: Record<string, unknown> = {}) {
    if (call.messageId) {
      const [msg] = await ctx.db
        .select({ content: schema.message.content, sentAt: schema.message.sentAt })
        .from(schema.message)
        .where(eq(schema.message.id, call.messageId))
        .limit(1);
      const content = {
        ...(msg?.content ?? {}),
        type: "call",
        status: call.status,
        durationSec: call.durationSec,
        ...extra,
      };
      await ctx.db.update(schema.message).set({ content }).where(eq(schema.message.id, call.messageId));
      if (msg)
        await ctx.db
          .update(schema.conversation)
          .set({ lastMessagePreview: messagePreview("call", content, call.direction), updatedAt: new Date() })
          .where(
            and(
              eq(schema.conversation.id, call.conversationId),
              sql`${schema.conversation.lastMessageAt} <= ${msg.sentAt.toISOString()}::timestamp`,
            ),
          );
      await publishInboxEvent(ctx.redis, call.organizationId, {
        type: "message.updated",
        conversationId: call.conversationId,
        branchId: call.branchId,
        messageId: call.messageId,
      });
    }
    await publishInboxEvent(ctx.redis, call.organizationId, {
      type: "call.updated",
      conversationId: call.conversationId,
      branchId: call.branchId,
      channelId: call.channelAccountId,
      callId: call.id,
      status: call.status as CallStatus,
    });
  }

  async function channelOf(call: Call) {
    const [account] = await ctx.db
      .select()
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, call.channelAccountId))
      .limit(1);
    return account?.status === "active" ? account : null;
  }

  /** A Meta refusal in plain words. */
  function refusal(err: unknown) {
    if (err instanceof GraphError)
      return String(err.details?.error_user_msg ?? err.details?.details ?? err.message);
    if (err instanceof GraphUncertainError) return "WhatsApp didn't answer in time.";
    return null;
  }

  /** Calls still ringing or talking that the caller may handle (a reload picks them up again). */
  app.get("/live", async (c) => {
    const access = c.var.access;
    const c0 = schema.call;
    const rows = await ctx.db
      .select()
      .from(c0)
      .where(
        and(
          eq(c0.organizationId, access.orgId),
          or(
            and(eq(c0.status, "ringing"), gt(c0.ringingAt, new Date(Date.now() - RING_MS))),
            and(inArray(c0.status, ["connecting", "active"]), eq(c0.answeredByUserId, access.userId)),
          ),
        ),
      )
      .orderBy(desc(c0.ringingAt))
      .limit(20);
    const mine: Call[] = [];
    for (const row of rows) if (await load(access, row.id)) mine.push(row);
    return c.json({ calls: await describe(mine, false) });
  });

  app.get("/:id", async (c) => {
    const call = await load(c.var.access, c.req.param("id"));
    if (!call) return fail(c, 404, "not_found");
    const [described] = await describe([call], true);
    return c.json({ call: described });
  });

  /** Picks up a ringing call with the browser's answer. The first teammate to answer gets it. */
  app.post("/:id/answer", async (c) => {
    const access = c.var.access;
    const parsed = await parseBody(c, z.object({ sdp: z.string().min(20).max(20_000) }));
    if ("error" in parsed) return parsed.error;
    const found = await load(access, c.req.param("id"));
    if (!found) return fail(c, 404, "not_found");
    if (found.status === "ringing" && Date.now() - found.ringingAt.getTime() > RING_MS)
      return fail(c, 410, "call_over", "This call has already ended.");

    const [claimed] = await ctx.db
      .update(schema.call)
      .set({
        status: "connecting",
        answeredByUserId: access.userId,
        answeredAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(schema.call.id, found.id), eq(schema.call.status, "ringing")))
      .returning();
    if (!claimed) {
      const [fresh] = await ctx.db.select().from(schema.call).where(eq(schema.call.id, found.id)).limit(1);
      if (fresh?.answeredByUserId && fresh.answeredByUserId !== access.userId) {
        const [who] = await describe([fresh], false);
        return fail(
          c,
          409,
          "already_answered",
          `${who?.answeredBy?.name ?? "Someone else"} answered this call.`,
        );
      }
      return fail(c, 410, "call_over", "This call is no longer ringing.");
    }

    const account = await channelOf(claimed);
    const [me] = await ctx.db
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, access.userId))
      .limit(1);
    const answeredBy = { id: access.userId, name: me?.name ?? null };
    try {
      if (!account) throw new Error("This number is no longer connected.");
      const token = accountRef(account).credentials.accessToken as string;
      await answerCall(
        metaGraph(),
        account.externalId,
        token,
        claimed.externalId,
        parsed.data.sdp,
        claimed.id,
      );
    } catch (err) {
      const reason = refusal(err) ?? (err as Error).message;
      const [failed] = await ctx.db
        .update(schema.call)
        .set({
          status: "failed",
          offerSdp: null,
          endedAt: new Date(),
          error: { message: reason },
          updatedAt: new Date(),
        })
        .where(eq(schema.call.id, claimed.id))
        .returning();
      if (failed) await settle(failed, { answeredBy });
      return fail(c, 422, "call_failed", `WhatsApp couldn't connect the call: ${reason}`);
    }

    const [active] = await ctx.db
      .update(schema.call)
      .set({ status: "active", offerSdp: null, startedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(schema.call.id, claimed.id), eq(schema.call.status, "connecting")))
      .returning();
    // The customer may have hung up while we were connecting; the end webhook already settled it.
    if (!active) return fail(c, 410, "call_over", "The customer hung up.");
    await settle(active, { answeredBy });
    const [described] = await describe([active], false);
    return c.json({ call: described });
  });

  /** Declines a ringing call: the customer hears that the business is busy. */
  app.post("/:id/decline", async (c) => {
    const access = c.var.access;
    const found = await load(access, c.req.param("id"));
    if (!found) return fail(c, 404, "not_found");
    const [declined] = await ctx.db
      .update(schema.call)
      .set({
        status: "rejected",
        offerSdp: null,
        endedByUserId: access.userId,
        endedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(schema.call.id, found.id), eq(schema.call.status, "ringing")))
      .returning();
    if (!declined) return c.json({ ok: true }); // Already picked up or over.
    const account = await channelOf(declined);
    if (account)
      await rejectCall(
        metaGraph(),
        account.externalId,
        accountRef(account).credentials.accessToken as string,
        declined.externalId,
      ).catch((err) => console.warn(`[calls] reject ${declined.id}: ${refusal(err) ?? err}`));
    await settle(declined);
    return c.json({ ok: true });
  });

  /** Hangs up a call in progress. Meta is told even when the audio already dropped (billing). */
  app.post("/:id/hangup", async (c) => {
    const access = c.var.access;
    const found = await load(access, c.req.param("id"));
    if (!found) return fail(c, 404, "not_found");
    if (found.answeredByUserId && found.answeredByUserId !== access.userId && !can(access, "chats.assign"))
      return fail(c, 403, "forbidden", "Only the person on the call can hang up.");
    const now = new Date();
    const [ended] = await ctx.db
      .update(schema.call)
      .set({
        status: "ended",
        endedByUserId: access.userId,
        endedAt: now,
        durationSec: found.startedAt ? Math.round((now.getTime() - found.startedAt.getTime()) / 1000) : 0,
        updatedAt: now,
      })
      .where(and(eq(schema.call.id, found.id), inArray(schema.call.status, ["connecting", "active"])))
      .returning();
    const account = await channelOf(found);
    if (account)
      await terminateCall(
        metaGraph(),
        account.externalId,
        accountRef(account).credentials.accessToken as string,
        found.externalId,
      ).catch((err) => console.warn(`[calls] terminate ${found.id}: ${refusal(err) ?? err}`));
    if (ended) await settle(ended);
    return c.json({ ok: true });
  });

  return app;
}
