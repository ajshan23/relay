import { showUsername } from "@relay/core";
import { messagePreview } from "@relay/core/inbox";
import { type Access, can, canSeeChat } from "@relay/core/permissions";
import { howToTell, type PushNews, pushWords } from "@relay/core/push";
import {
  and,
  countUnreadChats,
  countWaiting,
  type createDb,
  eq,
  inArray,
  loadAccessFor,
  schema,
  sql,
} from "@relay/db";
import { reportError } from "@relay/errors";
import type { Job, Queue } from "bullmq";
import type { ExpoPush, PushMessage } from "./expo";
import type { PushCallJob, PushJob, PushReceiptsJob, PushTestJob } from "./news";

/*
 * Notifications on the team's phones. Who hears about a chat is decided here, when it's sent: people who can
 * see it, only its assignee when it has one, not whoever has it open on a computer right now, and then by what
 * each phone asked for (@relay/core push.ts).
 */

type Db = ReturnType<typeof createDb>["db"];
type Device = typeof schema.pushDevice.$inferSelect;

/** News older than this isn't news: the phone was off. */
const TTL_S = 12 * 3600;
/** Browsers repeat "viewing" every 20 s (apps/api events/routes.ts). */
const WATCHING_MS = 30_000;
const RECEIPTS_AFTER_MS = 15 * 60_000;
/** While a call rings on phones it's looked at this often, and no longer than it can ring. */
const CALL_LOOK_MS = 2_500;
const CALL_LOOKS = 32;
/** A phone that hears about a call later than this can't answer it any more. */
const CALL_TTL_S = 45;

export function createPushProcessor({
  db,
  redis,
  expo,
  queue,
  now = () => new Date(),
}: {
  db: Db;
  redis: { hgetall(key: string): Promise<Record<string, string>> };
  expo: ExpoPush;
  queue: Pick<Queue<PushJob>, "add">;
  now?: () => Date;
}) {
  async function chatOf(news: PushNews) {
    const c = schema.conversation;
    const [row] = await db
      .select({
        id: c.id,
        organizationId: c.organizationId,
        branchId: c.branchId,
        channelId: c.channelAccountId,
        channelType: schema.channelAccount.type,
        assignedUserId: c.assignedUserId,
        kind: c.kind,
        windowExpiresAt: c.windowExpiresAt,
        contactName: schema.contact.name,
        profileName: schema.contactIdentity.profileName,
        phone: schema.contactIdentity.phone,
        username: schema.contactIdentity.username,
        groupSubject: schema.channelGroup.subject,
        agentName: schema.aiAgent.name,
      })
      .from(c)
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, c.channelAccountId))
      .leftJoin(schema.contact, eq(schema.contact.id, c.contactId))
      .leftJoin(schema.contactIdentity, eq(schema.contactIdentity.id, c.contactIdentityId))
      .leftJoin(schema.channelGroup, eq(schema.channelGroup.id, c.groupId))
      .leftJoin(schema.aiAgent, eq(schema.aiAgent.id, c.aiAgentId))
      .where(and(eq(c.id, news.conversationId), eq(c.organizationId, news.organizationId)))
      .limit(1);
    return row ?? null;
  }

  async function messageOf(id: string) {
    const m = schema.message;
    const [row] = await db
      .select({
        type: m.type,
        content: m.content,
        senderName: sql<
          string | null
        >`coalesce(${schema.contactIdentity.profileName}, ${schema.contactIdentity.phone})`,
      })
      .from(m)
      .leftJoin(schema.contactIdentity, eq(schema.contactIdentity.id, m.senderIdentityId))
      .where(eq(m.id, id))
      .limit(1);
    return row ?? null;
  }

  /** Phones signed in to this company, by person. */
  async function phonesOf(organizationId: string) {
    const rows = await db
      .select({ device: schema.pushDevice })
      .from(schema.pushDevice)
      .innerJoin(schema.session, eq(schema.session.id, schema.pushDevice.sessionId))
      .where(
        and(
          eq(schema.session.activeOrganizationId, organizationId),
          sql`${schema.session.expiresAt} > (now() at time zone 'utc')`,
        ),
      );
    const people = new Map<string, Device[]>();
    for (const { device } of rows) people.set(device.userId, [...(people.get(device.userId) ?? []), device]);
    return people;
  }

  /** People with this chat open on a computer. */
  async function watching(conversationId: string): Promise<Set<string>> {
    const all = await redis.hgetall(`relay:presence:${conversationId}`).catch(() => ({}));
    const since = now().getTime() - WATCHING_MS;
    return new Set(
      Object.entries(all).flatMap(([userId, raw]) => {
        try {
          return (JSON.parse(raw) as { at: number }).at > since ? [userId] : [];
        } catch {
          return [];
        }
      }),
    );
  }

  /** Sends, forgets phones that are gone, and asks for the receipts later. */
  async function deliver(to: { device: Device; message: PushMessage }[]) {
    if (!to.length) return;
    const outcomes = await expo.send(to.map((t) => t.message));
    const sent: PushReceiptsJob["sent"] = [];
    const gone: string[] = [];
    outcomes.forEach((o, i) => {
      const deviceId = to[i]?.device.id ?? "";
      if (o.status === "ok") {
        if (o.id) sent.push({ id: o.id, deviceId });
      } else if (o.error === "DeviceNotRegistered") gone.push(deviceId);
      else problem(o);
    });
    await forget(gone);
    if (sent.length)
      await queue.add(
        "receipts",
        { sent },
        {
          delay: RECEIPTS_AFTER_MS,
          attempts: 3,
          backoff: { type: "exponential", delay: 60_000 },
          removeOnComplete: true,
          removeOnFail: { age: 24 * 3600 },
        },
      );
  }

  const problem = (o: { message: string; error: string | null }) =>
    reportError(new Error(`Notification refused: ${o.error ?? o.message}`), {
      area: "phone notifications",
      group: o.error ?? "refused",
    });

  async function forget(deviceIds: string[]) {
    if (deviceIds.length)
      await db.delete(schema.pushDevice).where(inArray(schema.pushDevice.id, [...new Set(deviceIds)]));
  }

  /** A customer calls: every phone whose owner may answer rings, unless the AI agent always picks up. */
  async function ring(news: PushNews & { callId: string }) {
    const call = await callOf(news.callId);
    const chat = await chatOf(news);
    if (!chat || call?.status !== "ringing") return;
    const a = schema.aiAgent;
    const [agent] = await db
      .select({ id: a.id })
      .from(a)
      .where(
        and(
          eq(a.organizationId, news.organizationId),
          eq(a.branchId, call.branchId),
          eq(a.status, "live"),
          eq(a.answerCalls, "always"),
        ),
      )
      .limit(1);
    if (agent) return;
    const to: { device: Device; message: PushMessage }[] = [];
    for (const [userId, devices] of await phonesOf(news.organizationId)) {
      const ways = devices.flatMap((device) => {
        const way = howToTell(device.settings, news, chat.branchId, now());
        return way ? [{ device, way }] : [];
      });
      if (!ways.length) continue;
      const access = await loadAccessFor(db, news.organizationId, userId);
      const place = { branchId: chat.branchId, channelId: chat.channelId };
      if (!access || !canSeeChat(access, chat) || !can(access, "chats.reply", place)) continue;
      for (const { device, way } of ways)
        to.push({
          device,
          message: {
            ...callMessage(device, chat, news.callId),
            title: `${titleOf(chat)} is calling`,
            body: "WhatsApp voice call. Open Relay to answer.",
            data: { conversationId: chat.id, messageId: null, callId: news.callId, ringing: "1" },
            sound: way === "silent" ? null : "ring.wav",
            badge: await badge(access, device),
            channelId: way === "silent" ? "quiet" : "calls",
            interruptionLevel: way === "silent" ? "passive" : "active",
            priority: way === "silent" ? "normal" : "high",
            ttl: CALL_TTL_S,
          },
        });
    }
    await deliver(to);
    if (to.length) await lookLater({ callId: news.callId, deviceIds: to.map((t) => t.device.id), looks: 0 });
  }

  const lookLater = (job: PushCallJob) =>
    queue.add("call", job, {
      delay: CALL_LOOK_MS,
      attempts: 3,
      backoff: { type: "fixed", delay: 1_000 },
      removeOnComplete: true,
      removeOnFail: { age: 24 * 3600 },
    });

  async function callOf(id: string) {
    const c = schema.call;
    const [row] = await db
      .select({
        organizationId: c.organizationId,
        conversationId: c.conversationId,
        branchId: c.branchId,
        status: c.status,
        by: c.answeredByUserId,
        byName: schema.user.name,
        byAgent: c.answeredByAgentId,
      })
      .from(c)
      .leftJoin(schema.user, eq(schema.user.id, c.answeredByUserId))
      .where(eq(c.id, id))
      .limit(1);
    return row ?? null;
  }

  const callMessage = (device: Device, chat: { id: string }, callId: string) => ({
    to: device.token,
    threadId: chat.id,
    collapseId: callId,
    tag: callId,
  });

  /** It stopped ringing: what the phones say about it now takes the place of "is calling". */
  async function afterRinging({ callId, deviceIds, looks }: PushCallJob) {
    const call = await callOf(callId);
    if (!call) return;
    if (call.status === "ringing" && looks < CALL_LOOKS)
      return lookLater({ callId, deviceIds, looks: looks + 1 });
    const chat = await chatOf({ ...call, messageId: null, why: "call" });
    const devices = await db.select().from(schema.pushDevice).where(inArray(schema.pushDevice.id, deviceIds));
    if (!chat) return;
    const taken = call.byName ?? (call.byAgent ? (chat.agentName ?? "Your AI agent") : null);
    const body = taken
      ? `${taken} answered this call`
      : call.status === "rejected"
        ? "Voice call declined"
        : "Missed voice call";
    const to: { device: Device; message: PushMessage }[] = [];
    for (const device of devices) {
      // Whoever answered has it on screen.
      if (call.by === device.userId) continue;
      const access = await loadAccessFor(db, call.organizationId, device.userId);
      if (!access) continue;
      to.push({
        device,
        message: {
          ...callMessage(device, chat, callId),
          title: titleOf(chat),
          body,
          data: { conversationId: chat.id, messageId: null, callId },
          sound: null,
          badge: await badge(access, device),
          channelId: "quiet",
          interruptionLevel: "passive",
          priority: "high",
          ttl: TTL_S,
        },
      });
    }
    await deliver(to);
  }

  const titleOf = (chat: NonNullable<Awaited<ReturnType<typeof chatOf>>>) =>
    chat.kind === "group"
      ? (chat.groupSubject ?? "Group chat")
      : (chat.contactName ?? chat.profileName ?? chat.phone ?? showUsername(chat.username) ?? "A customer");

  async function tell(news: PushNews) {
    if (news.why === "call") return news.callId ? ring({ ...news, callId: news.callId }) : undefined;
    const chat = await chatOf(news);
    if (!chat) return;
    const people = await phonesOf(news.organizationId);
    if (!people.size) return;
    const [message, looking] = await Promise.all([
      news.messageId ? messageOf(news.messageId) : null,
      watching(chat.id),
    ]);
    if (news.messageId && !message) return;
    const title = titleOf(chat);
    const canAnswerHere =
      chat.channelType !== "email" && !!chat.windowExpiresAt && chat.windowExpiresAt > now();

    const to: { device: Device; message: PushMessage }[] = [];
    for (const [userId, devices] of people) {
      // Somebody's chat is theirs to answer, so only they hear about it.
      const theirs = news.why === "not_sent";
      if (
        theirs
          ? userId !== news.userId
          : looking.has(userId) || (chat.assignedUserId && chat.assignedUserId !== userId)
      )
        continue;
      const ways = devices.flatMap((device) => {
        const way = howToTell(device.settings, news, chat.branchId, now());
        return way ? [{ device, way }] : [];
      });
      if (!ways.length) continue;
      const access = await loadAccessFor(db, news.organizationId, userId);
      if (!access || !canSeeChat(access, chat)) continue;
      const mayReply =
        canAnswerHere && can(access, "chats.reply", { branchId: chat.branchId, channelId: chat.channelId });
      const waiting = chat.branchId ? await countWaiting(db, access, chat.branchId) : null;
      for (const { device, way } of ways) {
        const words = theirs
          ? { title: `Not sent to ${title}`, body: news.reason ?? "What you planned didn't go out." }
          : pushWords({
              title,
              kind: chat.kind,
              preview: message
                ? messagePreview(message.type, message.content, "inbound", message.senderName)
                : null,
              agentName: chat.agentName,
              reason: news.reason ?? null,
              showText: device.settings.showText,
            });
        const silent = way === "silent";
        const id = news.messageId ?? `${theirs ? "not-sent" : "handoff"}-${chat.id}`;
        to.push({
          device,
          message: {
            to: device.token,
            ...words,
            data: {
              conversationId: chat.id,
              messageId: news.messageId,
              // For the widget on the home screen: how many wait in this branch now.
              ...(waiting === null ? {} : { branchId: chat.branchId, waiting: String(waiting) }),
            },
            _contentAvailable: true,
            sound: silent ? null : "default",
            badge: await badge(access, device),
            threadId: chat.id,
            collapseId: id,
            tag: id,
            channelId: silent ? "quiet" : "messages",
            interruptionLevel: silent ? "passive" : "active",
            priority: silent ? "normal" : "high",
            ...(mayReply ? { categoryId: "reply" as const } : {}),
            ttl: TTL_S,
          },
        });
      }
    }
    await deliver(to);
  }

  const badge = (access: Access, device: Device) =>
    countUnreadChats(db, access, device.settings.mutedBranchIds);

  /** "Send a test" in the app: always with a sound, whatever the phone's choices. */
  async function test({ deviceId }: PushTestJob) {
    const [device] = await db
      .select()
      .from(schema.pushDevice)
      .where(eq(schema.pushDevice.id, deviceId))
      .limit(1);
    if (!device) return;
    await deliver([
      {
        device,
        message: {
          to: device.token,
          title: "Notifications work",
          body: "This is how Relay tells you that a customer wrote.",
          data: { conversationId: null, messageId: null },
          sound: "default",
          badge: 0,
          threadId: "test",
          collapseId: "test",
          tag: "test",
          channelId: "messages",
          interruptionLevel: "active",
          priority: "high",
          ttl: 600,
        },
      },
    ]);
  }

  /** What Apple and Google said: phones without the app any more are forgotten. */
  async function receipts({ sent }: PushReceiptsJob) {
    const found = await expo.receipts(sent.map((s) => s.id));
    const gone: string[] = [];
    for (const { id, deviceId } of sent) {
      const o = found.get(id);
      if (!o || o.status === "ok") continue;
      if (o.error === "DeviceNotRegistered") gone.push(deviceId);
      else problem(o);
    }
    await forget(gone);
  }

  return async function processPush(job: Pick<Job<PushJob>, "name" | "data">) {
    if (job.name === "tell") return tell(job.data as PushNews);
    if (job.name === "test") return test(job.data as PushTestJob);
    if (job.name === "call") return afterRinging(job.data as PushCallJob);
    if (job.name === "receipts") return receipts(job.data as PushReceiptsJob);
  };
}
