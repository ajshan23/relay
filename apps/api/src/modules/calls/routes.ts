import {
  answerCall,
  type CallRecipient,
  type CallRecording,
  callErrorText,
  GraphError,
  GraphUncertainError,
  getCallPermission,
  rejectCall,
  startCall,
  terminateCall,
} from "@relay/channels";
import { type CallStatus, messagePreview, newId, publishInboxEvent, showUsername } from "@relay/core";
import type { CallEntry } from "@relay/core/inbox-types";
import { canSeeChat } from "@relay/core/permissions";
import { and, desc, eq, gt, inArray, insertOutboundMessage, or, planOf, schema, sql } from "@relay/db";
import { Hono } from "hono";
import { z } from "zod";
import { accountRef, metaGraph } from "../../channels";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { requireSession } from "../auth/session";
import { type AccessEnv, can, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";
import { canWork, findConversation, visibleTo } from "../conversations/access";
import { outboxJobOptions } from "../conversations/routes";

/*
 * Voice calls (WhatsApp Calling). A customer's call rings in the browser of everyone who can reply in
 * that chat; the first to answer gets it. The browser makes the WebRTC answer (SDP) and these routes
 * hand it to Meta; the audio then flows between that browser and Meta, never through Relay.
 */

type Call = typeof schema.call.$inferSelect;
type Access = AccessEnv["Variables"]["access"];

/** A customer's call can only be picked up for about a minute after it started ringing. */
const RING_MS = 60_000;
const PAGE = 50;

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
        agentName: schema.aiAgent.name,
      })
      .from(schema.call)
      .innerJoin(schema.conversation, eq(schema.conversation.id, schema.call.conversationId))
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.call.channelAccountId))
      .leftJoin(schema.contact, eq(schema.contact.id, schema.call.contactId))
      .leftJoin(schema.contactIdentity, eq(schema.contactIdentity.id, schema.conversation.contactIdentityId))
      .leftJoin(schema.user, eq(schema.user.id, schema.call.answeredByUserId))
      .leftJoin(schema.aiAgent, eq(schema.aiAgent.id, schema.call.answeredByAgentId))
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
          r?.contactName ?? r?.profileName ?? showUsername(r?.username) ?? r?.contactPhone ?? "Customer",
        contactPhone: r?.contactPhone ?? null,
        channelName: r?.channelName ?? null,
        agentName: r?.agentName ?? null,
        messageId: c.messageId,
        ...(withOffer && c.status === "ringing" ? { offerSdp: c.offerSdp } : {}),
        ...(withOffer && c.direction === "outbound" && c.status === "active"
          ? { answerSdp: c.answerSdp }
          : {}),
        placedByUserId: c.placedByUserId,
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
      direction: call.direction,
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

  /** The number's "record and transcribe calls" setting, as WhatsApp takes it (null when off). */
  function recordingFor(
    account: typeof schema.channelAccount.$inferSelect,
    plan?: { features: { callRecording: boolean } },
  ): CallRecording | null {
    if (plan && !plan.features.callRecording) return null;
    const r = account.settings.callRecording;
    return r?.enabled
      ? { recording: true, transcription: true, purpose: r.purpose, language: r.language }
      : null;
  }

  /** A Meta refusal in plain words. */
  function refusal(err: unknown) {
    if (err instanceof GraphError)
      return (
        callErrorText(err.code) ?? String(err.details?.error_user_msg ?? err.details?.details ?? err.message)
      );
    if (err instanceof GraphUncertainError) return "WhatsApp didn't answer in time.";
    return null;
  }

  /**
   * The calls in the chats this person sees, newest first, a page at a time: ?branch=, ?show=missed (customers
   * nobody picked up for), ?before= the last call of the page before.
   */
  app.get("/", async (c) => {
    const access = c.var.access;
    const v = schema.call;
    const before = c.req.query("before");
    const rows = await ctx.db
      .select({
        call: v,
        channelName: schema.channelAccount.displayName,
        channelType: schema.channelAccount.type,
        contactName: schema.contact.name,
        profileName: schema.contactIdentity.profileName,
        phone: schema.contactIdentity.phone,
        username: schema.contactIdentity.username,
        userName: schema.user.name,
        agentName: schema.aiAgent.name,
        recorded: sql<boolean>`exists (select 1 from ${schema.attachment} a where a.message_id = ${v.messageId})`,
      })
      .from(v)
      .innerJoin(schema.conversation, eq(schema.conversation.id, v.conversationId))
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, v.channelAccountId))
      .leftJoin(schema.contact, eq(schema.contact.id, schema.conversation.contactId))
      .leftJoin(schema.contactIdentity, eq(schema.contactIdentity.id, schema.conversation.contactIdentityId))
      .leftJoin(schema.user, eq(schema.user.id, v.answeredByUserId))
      .leftJoin(schema.aiAgent, eq(schema.aiAgent.id, v.answeredByAgentId))
      .where(
        and(
          eq(v.organizationId, access.orgId),
          visibleTo(access, c.req.query("branch")),
          c.req.query("show") === "missed"
            ? and(eq(v.direction, "inbound"), eq(v.status, "missed"))
            : undefined,
          before
            ? sql`(${v.ringingAt}, ${v.id}) < (select x.ringing_at, x.id from ${v} x where x.id = ${before})`
            : undefined,
        ),
      )
      .orderBy(desc(v.ringingAt), desc(v.id))
      .limit(PAGE + 1);
    const calls: CallEntry[] = rows.slice(0, PAGE).map((r) => ({
      id: r.call.id,
      messageId: r.call.messageId,
      direction: r.call.direction,
      status: r.call.status,
      at: r.call.ringingAt.toISOString(),
      durationSec: r.call.durationSec,
      by: r.userName
        ? { id: r.call.answeredByUserId, name: r.userName }
        : r.agentName
          ? { id: null, name: r.agentName }
          : null,
      kept: r.recorded || !!r.call.transcript || !!r.call.summary,
      canOpen: can(access, "chats.reply", { branchId: r.call.branchId, channelId: r.call.channelAccountId }),
      chat: {
        id: r.call.conversationId,
        title: r.contactName ?? r.profileName ?? r.phone ?? showUsername(r.username) ?? "Customer",
        channelType: r.channelType,
        channelName: r.channelName,
      },
    }));
    return c.json({ calls, nextBefore: rows.length > PAGE ? (calls.at(-1)?.id ?? null) : null });
  });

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
            and(
              eq(c0.direction, "inbound"),
              eq(c0.status, "ringing"),
              gt(c0.ringingAt, new Date(Date.now() - RING_MS)),
            ),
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

  /**
   * A one-to-one WhatsApp chat the caller may call from: the chat, its number (with calling on) and
   * who to call. Returns a plain-words reason when calling isn't possible here.
   */
  async function callable(access: Access, conversationId: string) {
    const conversation = await findConversation(ctx, access, conversationId);
    if (!conversation) return { error: "That chat was not found." } as const;
    if (conversation.kind !== "direct") return { error: "Calls work in one-to-one chats only." } as const;
    if (!(await canWork(ctx, access, conversation)))
      return { error: "You can read this chat but not reply, so you can't call." } as const;
    const [account] = await ctx.db
      .select()
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, conversation.channelAccountId))
      .limit(1);
    if (account?.type !== "whatsapp" || account.status !== "active")
      return { error: "Calls work on connected WhatsApp numbers only." } as const;
    if (!account.settings.calling)
      return {
        error: "Calls are off for this number. Turn on Take WhatsApp calls in Settings > Channels.",
      } as const;
    const [identity] = conversation.contactIdentityId
      ? await ctx.db
          .select()
          .from(schema.contactIdentity)
          .where(eq(schema.contactIdentity.id, conversation.contactIdentityId))
          .limit(1)
      : [];
    const to: CallRecipient = {
      phone: identity?.phone ?? null,
      userId: identity && identity.externalId !== identity.phone ? identity.externalId : null,
    };
    if (!to.phone && !to.userId) return { error: "This customer has no WhatsApp number to call." } as const;
    return { conversation, account, to, token: accountRef(account).credentials.accessToken };
  }

  /** Whether the caller can call this chat's customer now, or ask them for permission first. */
  app.get("/permission", async (c) => {
    const found = await callable(c.var.access, c.req.query("conversationId") ?? "");
    if ("error" in found) return c.json({ canCall: false, canAsk: false, reason: found.error });
    try {
      const p = await getCallPermission(metaGraph(), found.account.externalId, found.token, found.to);
      const windowOpen =
        !!found.conversation.windowExpiresAt && found.conversation.windowExpiresAt > new Date();
      const reason = p.canCall
        ? null
        : p.status !== "none" && p.callAgainAt
          ? "You've reached WhatsApp's call limit for this person today."
          : !p.canAsk
            ? "You've already asked them for call permission (WhatsApp allows once a day, twice a week)."
            : !windowOpen
              ? "They haven't allowed calls. You can ask inside the 24-hour reply window, or wait for them to call you."
              : null;
      return c.json({
        canCall: p.canCall,
        canAsk: !p.canCall && p.canAsk && windowOpen,
        status: p.status,
        expiresAt: p.expiresAt,
        reason,
      });
    } catch (err) {
      return c.json({ canCall: false, canAsk: false, reason: refusal(err) ?? "WhatsApp didn't answer." });
    }
  });

  /**
   * Calls the chat's customer with the browser's offer. The call shows in the chat at once; the
   * customer's answer arrives by webhook when they pick up.
   */
  app.post("/", async (c) => {
    const access = c.var.access;
    const parsed = await parseBody(
      c,
      z.object({ conversationId: z.string(), sdp: z.string().min(20).max(20_000) }),
    );
    if ("error" in parsed) return parsed.error;
    const found = await callable(access, parsed.data.conversationId);
    if ("error" in found) return fail(c, 422, "cannot_call", found.error);
    const { conversation, account } = found;
    const [busy] = await ctx.db
      .select({ id: schema.call.id })
      .from(schema.call)
      .where(
        and(
          eq(schema.call.conversationId, conversation.id),
          inArray(schema.call.status, ["ringing", "connecting", "active"]),
          gt(schema.call.ringingAt, new Date(Date.now() - 2 * RING_MS)),
        ),
      )
      .limit(1);
    if (busy) return fail(c, 409, "call_in_progress", "There's already a call going on in this chat.");

    const callId = newId("call");
    const messageId = newId("message");
    const now = new Date();
    const [me] = await ctx.db
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, access.userId))
      .limit(1);
    const placedBy = { id: access.userId, name: me?.name ?? null };
    const content = {
      type: "call",
      callId,
      direction: "outbound",
      status: "ringing",
      durationSec: null,
      placedBy,
    };
    const call = await ctx.db.transaction(async (tx) => {
      // The chat entry is a record, not something to send: it never goes through the outbox.
      await tx.insert(schema.message).values({
        id: messageId,
        organizationId: conversation.organizationId,
        conversationId: conversation.id,
        channelAccountId: conversation.channelAccountId,
        direction: "outbound",
        senderType: "user",
        senderUserId: access.userId,
        type: "call",
        content,
        status: "sent",
        sentAt: now,
      });
      const [row] = await tx
        .insert(schema.call)
        .values({
          id: callId,
          organizationId: conversation.organizationId,
          branchId: conversation.branchId ?? account.branchId,
          channelAccountId: account.id,
          conversationId: conversation.id,
          contactId: conversation.contactId,
          messageId,
          externalId: callId,
          direction: "outbound",
          status: "ringing",
          placedByUserId: access.userId,
          answeredByUserId: access.userId,
          ringingAt: now,
        })
        .returning();
      await tx
        .update(schema.conversation)
        .set({
          lastMessageAt: now,
          lastMessagePreview: messagePreview("call", content, "outbound", placedBy.name),
          updatedAt: now,
        })
        .where(eq(schema.conversation.id, conversation.id));
      return row;
    });
    if (!call) throw new Error("call could not be saved");

    try {
      const wacid = await startCall(metaGraph(), account.externalId, found.token, {
        to: found.to,
        sdp: parsed.data.sdp,
        ourCallId: call.id,
        record: recordingFor(account, await planOf(ctx.db, account.organizationId)),
      });
      // The provider id, unless a webhook already put it there.
      await ctx.db
        .update(schema.call)
        .set({
          externalId: wacid,
          recordingRequested: !!recordingFor(account, await planOf(ctx.db, account.organizationId)),
          updatedAt: new Date(),
        })
        .where(and(eq(schema.call.id, call.id), eq(schema.call.externalId, call.id)));
    } catch (err) {
      const reason = refusal(err) ?? (err as Error).message;
      const [failed] = await ctx.db
        .update(schema.call)
        .set({ status: "failed", endedAt: new Date(), error: { message: reason }, updatedAt: new Date() })
        .where(eq(schema.call.id, call.id))
        .returning();
      if (failed) await settle(failed);
      return fail(c, 422, "call_failed", reason);
    }
    await settle(call);
    const [described] = await describe([call], false);
    return c.json({ call: described }, 201);
  });

  /**
   * Asks the customer for permission to call ("Allow" / "Don't allow"). WhatsApp only takes this
   * message inside the 24-hour reply window; their answer comes back as a message in the chat.
   */
  app.post("/ask", async (c) => {
    const access = c.var.access;
    const parsed = await parseBody(
      c,
      z.object({ conversationId: z.string(), text: z.string().trim().max(1024).optional() }),
    );
    if ("error" in parsed) return parsed.error;
    const found = await callable(access, parsed.data.conversationId);
    if ("error" in found) return fail(c, 422, "cannot_call", found.error);
    const { conversation } = found;
    if (!conversation.windowExpiresAt || conversation.windowExpiresAt <= new Date())
      return fail(
        c,
        409,
        "window_closed",
        "You can ask inside the 24-hour reply window only. Wait for them to message or call you.",
      );
    const [me] = await ctx.db
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, access.userId))
      .limit(1);
    const id = newId("message");
    const { message } = await insertOutboundMessage(ctx.db, {
      id,
      conversation,
      type: "interactive",
      content: {
        type: "interactive",
        kind: "call_permission_request",
        body: parsed.data.text || "May we call you on WhatsApp?",
      },
      senderType: "user",
      senderUserId: access.userId,
      senderName: me?.name ?? null,
    });
    await enqueue(ctx.queues.outbox, "send", { messageId: id }, { jobId: id, ...outboxJobOptions });
    await publishInboxEvent(ctx.redis, conversation.organizationId, {
      type: "conversation.updated",
      conversationId: conversation.id,
      branchId: conversation.branchId,
    });
    return c.json({ message }, 201);
  });

  /** What was kept of a call: the recording (a file on its chat entry), the transcript and the summary. */
  app.get("/:id/details", async (c) => {
    const call = await load(c.var.access, c.req.param("id"));
    if (!call) return fail(c, 404, "not_found");
    const [file] = call.messageId
      ? await ctx.db
          .select({ id: schema.attachment.id, status: schema.attachment.status })
          .from(schema.attachment)
          .where(eq(schema.attachment.messageId, call.messageId))
          .limit(1)
      : [];
    return c.json({
      recordingRequested: call.recordingRequested,
      recording: file ? { attachmentId: file.id, status: file.status } : null,
      transcript: call.transcript,
      summary: call.summary,
    });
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
      const record = recordingFor(account, await planOf(ctx.db, account.organizationId));
      await answerCall(
        metaGraph(),
        account.externalId,
        token,
        claimed.externalId,
        parsed.data.sdp,
        claimed.id,
        record,
      );
      if (record)
        await ctx.db
          .update(schema.call)
          .set({ recordingRequested: true })
          .where(eq(schema.call.id, claimed.id));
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
        // Hanging up before they picked up is a call they never answered.
        status: found.status === "ringing" ? "missed" : "ended",
        endedByUserId: access.userId,
        endedAt: now,
        durationSec:
          found.status === "ringing"
            ? null
            : found.startedAt
              ? Math.round((now.getTime() - found.startedAt.getTime()) / 1000)
              : 0,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.call.id, found.id),
          found.direction === "outbound"
            ? inArray(schema.call.status, ["ringing", "connecting", "active"])
            : inArray(schema.call.status, ["connecting", "active"]),
        ),
      )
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
