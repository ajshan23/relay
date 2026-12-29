import {
  type ChannelAdapter,
  GraphError,
  GraphUncertainError,
  type OutboundMessage,
  type Recipient,
} from "@relay/channels";
import { fileStorage, publishInboxEvent } from "@relay/core";
import { createBatcher } from "@relay/core/batch";
import { and, type createDb, eq, inArray, schema, sql } from "@relay/db";
import { reportError } from "@relay/errors";
import { DelayedError, type Job, UnrecoverableError } from "bullmq";
import type { Redis } from "ioredis";
import { perSecondFor, slowDown, takeSend } from "./rate";
import { accountRef, channels } from "./registry";

type Db = ReturnType<typeof createDb>["db"];
export type OutboxJob = { messageId: string };

/*
 * Sends one outbound message. The message row is the source of truth:
 *   queued/sending -> accepted (Meta took it) -> sent/delivered/read (from status webhooks)
 * Retries only when Meta said so or the request never left; a request that may have gone through
 * (timeout) is marked failed instead of resent, because a duplicate message is worse than a missing one.
 */
const mediaTypes = new Set(["image", "video", "audio", "document", "sticker"]);

type Account = typeof schema.channelAccount.$inferSelect;
type UploadFile = typeof schema.attachment.$inferSelect & { storageKey: string };

/** Meta's "this number sends too fast" (130429), and its limits for the whole account or app. */
const TOO_FAST = new Set([130429, 80007, 4]);
/** A message kept waiting by those this long is given up instead. */
const TOO_FAST_FOR_MS = 10 * 60_000;

export function createOutboxProcessor({ db, redis }: { db: Db; redis: Redis }) {
  const storage = fileStorage();

  // Dozens of messages are sent at once: what each needs from the database is asked and saved in groups.
  const load = createBatcher(
    async (ids: string[]) => {
      const rows = await db
        .select({
          message: schema.message,
          account: schema.channelAccount,
          conversation: schema.conversation,
          identity: schema.contactIdentity,
          group: schema.channelGroup,
          broadcastStatus: schema.broadcast.status,
        })
        .from(schema.message)
        .innerJoin(schema.conversation, eq(schema.conversation.id, schema.message.conversationId))
        .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.message.channelAccountId))
        // A direct chat has a customer identity; a group chat has a group.
        .leftJoin(
          schema.contactIdentity,
          eq(schema.contactIdentity.id, schema.conversation.contactIdentityId),
        )
        .leftJoin(schema.channelGroup, eq(schema.channelGroup.id, schema.conversation.groupId))
        .leftJoin(schema.broadcast, eq(schema.broadcast.id, schema.message.broadcastId))
        .where(inArray(schema.message.id, ids));
      const byId = new Map(rows.map((r) => [r.message.id, r]));
      return ids.map((id) => byId.get(id) ?? null);
    },
    { max: 50, parallel: 2 },
  );
  /** Queued → sending, by the update itself: of two jobs for one message only the first gets true. */
  const claim = createBatcher(
    async (ids: string[]) => {
      const rows = await db
        .update(schema.message)
        .set({ status: "sending" })
        .where(and(inArray(schema.message.id, ids), eq(schema.message.status, "queued")))
        .returning({ id: schema.message.id });
      const claimed = new Set(rows.map((r) => r.id));
      return ids.map((id) => claimed.delete(id));
    },
    // Asked again after a lost connection it would say "not yours" to messages it did claim. Failing the
    // jobs instead lets their next try see what happened.
    { alone: false },
  );
  const saveAccepted = createBatcher(async (sent: { id: string; ext: string }[]) => {
    // A status webhook may already have moved it further; only step up from queued/sending.
    // Rows are taken in the same order as receipts.ts does, so the two never wait for each other.
    await db.execute(sql`
      with s as (
        select * from jsonb_to_recordset(${JSON.stringify(sent)}::jsonb) as x(id text, ext text)
      ), locked as (
        select m.id from message m where m.id in (select id from s) order by m.id for no key update
      )
      update message m set
        external_id = coalesce(m.external_id, s.ext),
        status = case when m.status in ('queued', 'sending') then 'accepted'::message_status else m.status end,
        accepted_at = now() at time zone 'utc',
        error = null
      from s where m.id = s.id and m.id in (select id from locked)`);
    return sent;
  });

  /**
   * Hands a stored file to a channel number once and reuses the channel's media id for later sends
   * from that number (WhatsApp keeps media 30 days; reused for 25). A broadcast uploads its file once
   * per number, not once per recipient. Files from before stored_file upload as before.
   */
  async function uploadOnce(file: UploadFile, adapter: ChannelAdapter, account: Account) {
    if (!file.fileId) return uploadNow(file, adapter, account);
    // A broadcast's first messages all need its picture at the same moment: one upload serves them.
    const key = `${file.fileId}:${account.id}`;
    const running = uploads.get(key) ?? uploadNow(file, adapter, account).finally(() => uploads.delete(key));
    uploads.set(key, running);
    return running;
  }
  const uploads = new Map<string, Promise<string>>();

  async function uploadNow(
    file: typeof schema.attachment.$inferSelect & { storageKey: string },
    adapter: ChannelAdapter,
    account: typeof schema.channelAccount.$inferSelect,
  ) {
    const pm = schema.providerMedia;
    if (file.fileId) {
      const [hit] = await db
        .select({ id: pm.providerMediaId })
        .from(pm)
        .where(
          and(
            eq(pm.fileId, file.fileId),
            eq(pm.channelAccountId, account.id),
            sql`${pm.uploadedAt} > (now() at time zone 'utc') - interval '25 days'`,
          ),
        )
        .limit(1);
      if (hit) return hit.id;
    }
    const { providerMediaId } = await adapter.uploadMedia(accountRef(account), {
      bytes: await storage.get(file.storageKey),
      mimeType: file.mimeType ?? "application/octet-stream",
      fileName: file.fileName ?? file.id,
    });
    if (file.fileId)
      await db
        .insert(pm)
        .values({ fileId: file.fileId, channelAccountId: account.id, providerMediaId })
        .onConflictDoUpdate({
          target: [pm.fileId, pm.channelAccountId],
          set: { providerMediaId, uploadedAt: new Date() },
        });
    return providerMediaId;
  }

  /** The file of an outbound media message, handed to the channel once (the id is kept for retries). */
  async function providerMediaFor(
    messageId: string,
    adapter: ChannelAdapter,
    account: typeof schema.channelAccount.$inferSelect,
  ) {
    const [file] = await db
      .select()
      .from(schema.attachment)
      .where(eq(schema.attachment.messageId, messageId))
      .limit(1);
    if (!file?.storageKey) throw new UnrecoverableError("the file of this message is missing");
    if (file.providerMediaId) return { id: file.providerMediaId, file };
    try {
      const providerMediaId = await uploadOnce({ ...file, storageKey: file.storageKey }, adapter, account);
      await db.update(schema.attachment).set({ providerMediaId }).where(eq(schema.attachment.id, file.id));
      return { id: providerMediaId, file };
    } catch (err) {
      // An upload never reaches the customer, so an unanswered one is safe to retry.
      if (err instanceof GraphUncertainError) throw new Error(err.message);
      throw err;
    }
  }

  async function fail(messageId: string, error: Record<string, unknown>) {
    const [row] = await db
      .update(schema.message)
      .set({ status: "failed", failedAt: new Date(), error })
      .where(and(eq(schema.message.id, messageId), inArray(schema.message.status, ["queued", "sending"])))
      .returning({
        broadcastId: schema.message.broadcastId,
        channelAccountId: schema.message.channelAccountId,
      });
    if (row?.broadcastId) await haltBroadcast(row.broadcastId, row.channelAccountId, error);
  }

  /**
   * A broadcast message failed in a way that means the rest would fail too (a bad template) or that
   * sending more is unsafe (spam limit, billing): pause or stop the broadcast now, not on the engine's
   * next tick, so the messages already queued behind it are held back by the check before sending.
   */
  async function haltBroadcast(
    broadcastId: string,
    channelAccountId: string,
    error: Record<string, unknown>,
  ) {
    const [account] = await db
      .select({ type: schema.channelAccount.type })
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, channelAccountId))
      .limit(1);
    const action = account
      ? channels()
          .get(account.type)
          ?.broadcastError?.(error.code as number | undefined, String(error.message ?? ""))
      : undefined;
    if (action?.action !== "stop" && action?.action !== "pause") return;
    await db
      .update(schema.broadcast)
      .set({
        status: action.action === "stop" ? "stopped" : "paused",
        pauseReason: action.pauseReason,
        pauseDetail: action.reason,
        updatedAt: new Date(),
        ...(action.action === "stop" ? { completedAt: new Date() } : {}),
      })
      .where(and(eq(schema.broadcast.id, broadcastId), eq(schema.broadcast.status, "sending")));
  }

  /**
   * Records that the channel accepted the message. Must never cause a resend: if saving fails it is
   * retried here, and if it still fails the job stops; the channel's status webhooks (which carry our
   * message id) fill the result in later.
   */
  async function recordAccepted(messageId: string, externalId: string) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await saveAccepted({ id: messageId, ext: externalId });
        return;
      } catch (err) {
        if (attempt === 3) {
          reportError(err, {
            area: "sending",
            ids: { messageId, externalId },
            group: "sent but not recorded",
          });
          throw new UnrecoverableError("sent, but the result could not be recorded");
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
  }

  /** Puts the job back until the next second when its number has used up this one's sends. */
  async function throttle(
    job: Job<OutboxJob>,
    account: typeof schema.channelAccount.$inferSelect,
    bulk: boolean,
    token?: string,
  ) {
    const waitMs = await takeSend(redis, account.id, perSecondFor(account, bulk));
    if (waitMs && token) {
      await job.moveToDelayed(Date.now() + waitMs, token);
      throw new DelayedError();
    }
  }

  type Row = NonNullable<Awaited<ReturnType<typeof load>>>;

  /** Tells open inboxes the message changed (accepted, failed). */
  async function announce({ message, conversation }: Row) {
    // Broadcast messages land quietly: no live event for each of thousands of sends.
    if (message.broadcastId) return;
    await publishInboxEvent(redis, conversation.organizationId, {
      type: "message.updated",
      conversationId: conversation.id,
      branchId: conversation.branchId,
      messageId: message.id,
    });
  }

  return async function sendAndAnnounce(job: Job<OutboxJob>, token?: string) {
    const row = await load(job.data.messageId);
    if (!row) return;
    try {
      await sendOutbound(row, job, token);
    } catch (err) {
      // Put back for a moment: nothing to show.
      if (!(err instanceof DelayedError)) await announce(row);
      throw err;
    }
    await announce(row);
  };

  async function sendOutbound(row: Row, job: Job<OutboxJob>, token?: string) {
    const { message, account, conversation, identity, group } = row;
    if (message.status !== "queued" && message.status !== "sending") return; // Already sent or given up.
    // "sending" on arrival means an earlier attempt reached the send call and did not finish
    // (a crash, or a failure after Meta accepted it). It may have been sent: never send twice.
    if (message.status === "sending") {
      await fail(message.id, {
        reason: "unknown",
        message: "An earlier attempt may already have sent this message, so it was not sent again.",
      });
      throw new UnrecoverableError("previous attempt may have sent it");
    }

    // A broadcast paused or stopped since this was queued: don't send it.
    if (message.broadcastId) {
      if (row.broadcastStatus !== "sending") {
        const r = schema.broadcastRecipient;
        await db.transaction(async (tx) => {
          await tx
            .update(r)
            .set(
              row.broadcastStatus === "paused"
                ? { status: "pending", messageId: null, updatedAt: new Date() }
                : { status: "skipped", skipReason: "stopped", messageId: null, updatedAt: new Date() },
            )
            .where(eq(r.messageId, message.id));
          await tx.delete(schema.message).where(eq(schema.message.id, message.id));
        });
        return;
      }
    }

    if (account.status !== "active") {
      await fail(message.id, { reason: "channel_unavailable", message: `The channel is ${account.status}` });
      throw new UnrecoverableError("channel not active");
    }
    // Templates are what channels allow outside the window; everything else needs it open.
    const isTemplate = message.type === "template";
    const adapterCaps = channels().get(account.type)?.capabilities;
    // Email has no reply window: anything can be sent at any time.
    const noWindow =
      !!adapterCaps && adapterCaps.replyWindowHours === null && !adapterCaps.templatesOutsideWindow;
    if (
      !isTemplate &&
      !noWindow &&
      (!conversation.windowExpiresAt || conversation.windowExpiresAt <= new Date())
    ) {
      await fail(message.id, {
        reason: "window_closed",
        message: "The reply window closed before the message was sent",
      });
      throw new UnrecoverableError("window closed");
    }
    const adapter = channels().get(account.type);
    if (!adapter) {
      await fail(message.id, {
        reason: "unsupported_channel",
        message: `Sending on ${account.type} is not built yet`,
      });
      throw new UnrecoverableError("unsupported channel");
    }
    let to: Recipient;
    if (conversation.kind === "group") {
      if (!group?.externalId || group.status !== "active") {
        await fail(message.id, {
          reason: "group_unavailable",
          message: `The group is ${group?.status ?? "missing"}`,
        });
        throw new UnrecoverableError("group not active");
      }
      const allowed: string[] = adapter.capabilities.groups?.outboundTypes ?? [];
      if (!allowed.includes(message.type)) {
        await fail(message.id, {
          reason: "unsupported_in_group",
          message: `This channel cannot send ${message.type} messages to groups`,
        });
        throw new UnrecoverableError("type not allowed in group");
      }
      to = { kind: "group", groupExternalId: group.externalId };
    } else {
      if (!identity) throw new UnrecoverableError("direct conversation without identity");
      to =
        account.type === "email" || account.type === "webchat"
          ? { kind: "direct", phone: null, userId: identity.externalId }
          : {
              kind: "direct",
              phone: identity.phone,
              userId: identity.externalId.includes(".") ? identity.externalId : null,
            };
    }

    // Files are handed to the channel first; that step is safe to retry, the send itself is not.
    // An email carries its files inside it: read them from storage now.
    const emailFiles: { bytes: Uint8Array; mimeType: string; fileName: string }[] = [];
    if (message.type === "email") {
      const files = await db
        .select()
        .from(schema.attachment)
        .where(eq(schema.attachment.messageId, message.id));
      for (const f of files) {
        if (!f.storageKey) {
          await fail(message.id, { reason: "error", message: `The file ${f.fileName ?? ""} is missing.` });
          throw new UnrecoverableError("email file missing");
        }
        emailFiles.push({
          bytes: await storage.get(f.storageKey),
          mimeType: f.mimeType ?? "application/octet-stream",
          fileName: f.fileName ?? f.id,
        });
      }
    }

    const media =
      mediaTypes.has(message.type) && account.type !== "email"
        ? await providerMediaFor(message.id, adapter, account).catch(async (err) => {
            if (err instanceof GraphError && err.kind !== "retryable" && err.kind !== "rateLimited") {
              await fail(message.id, { reason: err.kind, code: err.code ?? null, message: err.message });
              throw new UnrecoverableError(err.message);
            }
            if (err instanceof UnrecoverableError)
              await fail(message.id, { reason: "error", message: err.message });
            throw err;
          })
        : null;

    // A template with a picture, video or file header hands that file to the channel first.
    let headerMedia: Extract<OutboundMessage, { type: "template" }>["headerMedia"];
    const header = (message.content as { header?: { kind: string; attachmentId?: string | null } | null })
      .header;
    // So does a link button with a picture, video or file on top.
    // …and a catalogue card: reply buttons with the item's main photo on top.
    const interactiveKind =
      message.type === "interactive" ? (message.content as { kind?: string }).kind : null;
    const isLinkButton = interactiveKind === "cta_url" || interactiveKind === "buttons";
    if ((isTemplate || isLinkButton) && header && header.kind !== "text" && header.attachmentId) {
      const [file] = await db
        .select()
        .from(schema.attachment)
        .where(eq(schema.attachment.id, header.attachmentId))
        .limit(1);
      if (!file?.storageKey) {
        await fail(message.id, { reason: "error", message: "The file on top of this message is missing." });
        throw new UnrecoverableError("header file missing");
      }
      const providerMediaId = await uploadOnce(
        { ...file, storageKey: file.storageKey },
        adapter,
        account,
      ).catch(async (err) => {
        // Nothing was sent yet, so temporary failures retry; a refusal fails the message.
        const temporary =
          err instanceof GraphUncertainError ||
          (err instanceof GraphError && (err.kind === "retryable" || err.kind === "rateLimited"));
        const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
        if (temporary && !lastAttempt)
          throw err instanceof GraphUncertainError ? new Error(err.message) : err;
        await fail(message.id, {
          reason: "error",
          message: err instanceof Error ? err.message : String(err),
        });
        throw new UnrecoverableError("template header upload failed");
      });
      headerMedia = {
        kind: header.kind as "image" | "video" | "document",
        providerMediaId,
        fileName: file.fileName ?? undefined,
      };
    }

    // Carousel cards carry their pictures as links WhatsApp fetches: signed for a week.
    let carouselLinks: Map<string, string> | undefined;
    // (The website's chat window gets its own when it loads the message.)
    if (interactiveKind === "carousel" && account.type !== "webchat") {
      const cards = ((message.content as { cards?: { fileId?: string }[] }).cards ?? []).map(
        (c) => c.fileId ?? "",
      );
      const files = cards.length
        ? await db
            .select({
              id: schema.storedFile.id,
              storageKey: schema.storedFile.storageKey,
              mimeType: schema.storedFile.mimeType,
            })
            .from(schema.storedFile)
            .where(
              and(
                inArray(schema.storedFile.id, cards),
                eq(schema.storedFile.organizationId, message.organizationId),
              ),
            )
        : [];
      carouselLinks = new Map();
      for (const f of files) {
        const link = await storage.signedUrl(f.storageKey, {
          expiresIn: 7 * 24 * 3600,
          contentType: f.mimeType,
          inline: true,
        });
        if (link) carouselLinks.set(f.id, link);
      }
      if (cards.length < 2 || cards.some((id) => !carouselLinks?.has(id))) {
        await fail(message.id, {
          reason: "error",
          message:
            "The pictures for these cards couldn't be prepared (they need file storage that gives links).",
        });
        throw new UnrecoverableError("carousel media missing");
      }
    }

    await throttle(job, account, !!message.broadcastId, token);
    // If two jobs for one message ever run together, only one sends it.
    if (!(await claim(message.id))) return;

    const content = message.content as {
      type: string;
      text?: string;
      caption?: string | null;
      name?: string;
      language?: string;
      values?: Record<string, string>;
      auth?: boolean;
      header?: { kind: string; attachmentId?: string | null } | null;
    };
    let replyToExternalId: string | undefined;
    if (message.replyToMessageId) {
      const [target] = await db
        .select({ externalId: schema.message.externalId })
        .from(schema.message)
        .where(eq(schema.message.id, message.replyToMessageId))
        .limit(1);
      replyToExternalId = target?.externalId ?? undefined;
    }
    // A reaction points at a message by its provider id, known once that message was accepted.
    let reactionTarget: string | null = null;
    if (message.type === "reaction") {
      const r = message.content as { targetMessageId?: string; targetExternalId?: string };
      if (r.targetExternalId) reactionTarget = r.targetExternalId;
      else if (r.targetMessageId) {
        const [target] = await db
          .select({ externalId: schema.message.externalId })
          .from(schema.message)
          .where(eq(schema.message.id, r.targetMessageId))
          .limit(1);
        reactionTarget = target?.externalId ?? null;
      }
      if (!reactionTarget) {
        await fail(message.id, {
          reason: "error",
          message: "That message hasn't reached WhatsApp, so it can't get a reaction.",
        });
        throw new UnrecoverableError("reaction target has no provider id");
      }
    }
    const outbound: OutboundMessage =
      message.type === "email"
        ? emailOutbound(message.content, emailFiles)
        : reactionTarget
          ? {
              type: "reaction",
              targetExternalId: reactionTarget,
              emoji: (message.content as { emoji?: string }).emoji ?? "",
            }
          : message.type === "interactive"
            ? interactiveOutbound(message.content, replyToExternalId, headerMedia, carouselLinks)
            : message.type === "location"
              ? locationOutbound(message.content, replyToExternalId)
              : isTemplate
                ? {
                    type: "template",
                    name: content.name ?? "",
                    language: content.language ?? "en",
                    values: content.values ?? {},
                    auth: !!content.auth,
                    headerMedia,
                    quickReplyPayloads: (
                      message.content as { quickReplyPayloads?: { index: number; payload: string }[] }
                    ).quickReplyPayloads,
                    linkButtons: (message.content as { linkButtons?: { index: number; value: string }[] })
                      .linkButtons,
                    linkOnly: (message.content as { linkOnly?: string[] }).linkOnly,
                    replyToExternalId,
                  }
                : media
                  ? {
                      type: message.type as "image" | "video" | "audio" | "document" | "sticker",
                      providerMediaId: media.id,
                      caption: content.caption ?? undefined,
                      fileName: media.file.fileName ?? undefined,
                      voice:
                        message.type === "audio" && (message.content as { voice?: boolean }).voice === true,
                      replyToExternalId,
                    }
                  : { type: "text", text: content.text ?? "", replyToExternalId };

    try {
      const { externalId } = await adapter.send(accountRef(account), to, outbound, message.id);
      await recordAccepted(message.id, externalId);
    } catch (err) {
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      if (err instanceof GraphUncertainError) {
        await fail(message.id, {
          reason: "unknown",
          message: `${err.message}. It may or may not have been delivered, so it was not resent.`,
        });
        throw new UnrecoverableError(err.message);
      }
      if (err instanceof GraphError) {
        const detail = {
          reason: err.kind,
          code: err.code ?? null,
          // 131062: login-code templates need a phone number, and this person shares only a WhatsApp username.
          message:
            err.code === 131062
              ? "This person uses a WhatsApp username and hasn't shared their phone number, so a login-code template can't be sent to them."
              : err.message,
          details: err.details ?? null,
        };
        if (err.kind === "authFailed") {
          await db
            .update(schema.channelAccount)
            .set({
              status: "error",
              statusReason: `Meta stopped accepting Relay's access to this number (${err.message}). Reconnect it in Settings → Channels.`,
              updatedAt: new Date(),
            })
            .where(eq(schema.channelAccount.id, account.id));
        }
        // Too fast: the whole number slows down, and this message waits its turn again. That's nobody's
        // failure, so it doesn't use up the message's tries.
        if (err.code !== undefined && TOO_FAST.has(err.code) && token) {
          await slowDown(redis, account.id);
          // Broadcasts plan fewer messages for this number meanwhile (broadcasts/engine.ts).
          await redis.set(`bc:slow:${account.id}`, "1", "PX", 30_000);
          if (Date.now() - job.timestamp < TOO_FAST_FOR_MS) {
            await db
              .update(schema.message)
              .set({ status: "queued", error: detail })
              .where(eq(schema.message.id, message.id));
            await job.moveToDelayed(Date.now() + 1000 + Math.random() * 2000, token);
            throw new DelayedError();
          }
        }
        if (err.kind === "retryable" || err.kind === "rateLimited") {
          if (lastAttempt) await fail(message.id, detail);
          else
            await db
              .update(schema.message)
              .set({ status: "queued", error: detail })
              .where(eq(schema.message.id, message.id));
          throw err;
        }
        await fail(message.id, detail);
        throw new UnrecoverableError(err.message);
      }
      if (lastAttempt)
        await fail(message.id, {
          reason: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      throw err;
    }
  }
}

/**
 * A stored interactive message (see packages/channels OutboundMessage "interactive"): a question with
 * choices, a link button, or a location request.
 */
function interactiveOutbound(
  content: Record<string, unknown>,
  replyToExternalId?: string,
  headerMedia?: { kind: "image" | "video" | "document"; providerMediaId: string; fileName?: string },
  carouselLinks?: Map<string, string>,
): OutboundMessage {
  const c = content as {
    kind?: string;
    body?: string;
    buttonText?: string;
    footer?: string | null;
    options?: { id: string; title: string; description?: string }[];
    button?: { text: string; url: string };
  };
  if (c.kind === "location_request")
    return { type: "interactive", kind: "location_request", body: c.body ?? "", replyToExternalId };
  if (c.kind === "call_permission_request")
    return { type: "interactive", kind: "call_permission_request", body: c.body ?? "", replyToExternalId };
  if (c.kind === "carousel") {
    const cards = (content.cards ?? []) as {
      fileId: string;
      mediaKind: "image" | "video";
      body?: string;
      buttons: { id: string; title: string }[];
    }[];
    return {
      type: "interactive",
      kind: "carousel",
      body: c.body ?? "",
      cards: cards.map((card) => ({
        media: { kind: card.mediaKind, link: carouselLinks?.get(card.fileId) ?? "" },
        body: card.body,
        buttons: card.buttons,
      })),
      replyToExternalId,
    };
  }
  if (c.kind === "cta_url")
    return {
      type: "interactive",
      kind: "cta_url",
      body: c.body ?? "",
      button: c.button ?? { text: "Open", url: "" },
      headerMedia,
      footer: c.footer ?? undefined,
      replyToExternalId,
    };
  return {
    type: "interactive",
    kind: c.kind === "list" ? "list" : "buttons",
    body: c.body ?? "",
    options: c.options ?? [],
    buttonText: c.buttonText,
    footer: c.footer ?? undefined,
    ...(c.kind !== "list" && headerMedia ? { headerMedia } : {}),
    replyToExternalId,
  };
}

/** A stored map pin. */
function locationOutbound(content: Record<string, unknown>, replyToExternalId?: string): OutboundMessage {
  const c = content as {
    latitude?: number;
    longitude?: number;
    name?: string | null;
    address?: string | null;
  };
  return {
    type: "location",
    latitude: Number(c.latitude),
    longitude: Number(c.longitude),
    name: c.name ?? undefined,
    address: c.address ?? undefined,
    replyToExternalId,
  };
}

/** A stored email (content.type "email", outbound) as the channel sends it. */
function emailOutbound(
  content: Record<string, unknown>,
  attachments: { bytes: Uint8Array; mimeType: string; fileName: string }[],
): OutboundMessage {
  const c = content as {
    subject?: string;
    html?: string | null;
    text?: string;
    cc?: { address: string }[];
    bcc?: { address: string }[];
    inReplyTo?: string | null;
    references?: string[];
    headers?: Record<string, string>;
  };
  return {
    type: "email",
    subject: c.subject ?? "",
    html: c.html ?? "",
    text: c.text ?? "",
    cc: (c.cc ?? []).map((a) => a.address),
    bcc: (c.bcc ?? []).map((a) => a.address),
    inReplyTo: c.inReplyTo ?? null,
    references: c.references ?? [],
    headers: c.headers,
    attachments,
  };
}
