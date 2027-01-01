import {
  type AccountEvent,
  type AccountHealthEvent,
  agentMayAnswer,
  type CallConnectEvent,
  type CallRecordingEvent,
  type CallStatusEvent,
  type CallTerminateEvent,
  type ChannelIdentity,
  type ChannelRegistry,
  type ContactChangedEvent,
  type ContactsSyncedEvent,
  type ContactUnreachableEvent,
  type GroupEvent,
  type HistoryProgressEvent,
  identityScope,
  type MessageEditedEvent,
  type MessageReceived,
  type MessageRevokedEvent,
  type MessageStatusEvent,
  type NormalizedEvent,
  type PhoneAppMessageEvent,
  type ReactionEvent,
  type StoredStatus,
  statusesBefore,
  type TemplatePurposeEvent,
  type TemplateQualityEvent,
  type TemplateStatusEvent,
  toStoredStatus,
  windowExpiresAt,
} from "@relay/channels";
import {
  ALWAYS_OPEN,
  type InboxEvent,
  type MessagePreview,
  type MessageTick,
  messagePreview,
  newId,
} from "@relay/core";
import type { InboundEventPayload } from "@relay/core/automations";
import { createInOrder } from "@relay/core/batch";
import { optOutReply } from "@relay/core/contacts";
import {
  type AnyColumn,
  and,
  type createDb,
  detailsAreTheirs,
  eq,
  followChannelPurpose,
  inArray,
  isNull,
  ne,
  or,
  planChannelPurpose,
  type SQL,
  schema,
  sql,
  WEBSITE_VISITOR,
} from "@relay/db";
import { reportError } from "@relay/errors";
import { AGENT_PICKUP_DELAY_MS } from "../calls/voice/answer";
import { liveBridges } from "../calls/voice/registry";
import { createReceiptWriter } from "./receipts";

/*
 * Turns stored webhook events into contacts, conversations, groups and messages, for any channel.
 * Safe to run twice on the same event: messages are unique per channel and provider id, statuses and
 * receipts only move forward, and group changes are idempotent.
 */

type Db = ReturnType<typeof createDb>["db"];
type Account = typeof schema.channelAccount.$inferSelect;
type Group = typeof schema.channelGroup.$inferSelect;
type Identity = typeof schema.contactIdentity.$inferSelect;

/**
 * The later of a timestamp column and a time. Timestamps are stored as UTC without a zone, the way
 * Drizzle writes them, so the time is passed as a UTC string and cast.
 */
/** How long a customer's call rings before it can no longer be answered (Meta: about 30–60 s). */
const CALL_ANSWER_MS = 60_000;

function latest(column: AnyColumn, at: Date) {
  return sql`greatest(${column}, ${at.toISOString()}::timestamptz at time zone 'UTC')`;
}

export type IngestResult = {
  events: number;
  unrouted: number;
  media: string[];
  /** What changed, for live updates in open inboxes. */
  changed: { organizationId: string; event: InboxEvent }[];
  /** New customer messages, for the team's phones. Not automatic mail, nor reactions. */
  received: { organizationId: string; conversationId: string; messageId: string }[];
  /** Call transcripts to fetch from the channel (WhatsApp keeps them 7 days). */
  transcripts: { callId: string; providerMediaId: string }[];
  /** Calls the AI agent should pick up (after delayMs). */
  voiceAnswers: { callId: string; agentId: string; delayMs: number }[];
};

/** Called inside the transaction that stores a new customer message in a one-to-one chat. */
export type InboundHook = (
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  event: InboundEventPayload,
) => Promise<void>;

/**
 * The same as one SQL expression, selected inside the statement that stores the message (null: nothing to
 * do now). It must not raise: an {error} in its result is logged and the message stays stored.
 */
export type InboundCall = (event: InboundEventPayload) => SQL | null;

type IngestHooks = {
  onInbound?: InboundHook;
  /** Used instead of onInbound for customers we already know (the fast path). */
  inboundCall?: InboundCall;
  /** After the transaction that called onInbound committed (wakes the automation worker now). */
  afterInbound?: () => void;
};
type AccountCache = Map<string, { account: Account; until: number }>;

/**
 * Many webhooks are ingested at the same time, so each call gets a run of its own: what one webhook
 * changed must never end up in another's result (its live updates and calls would be lost). Only the
 * channel cache is shared.
 */
export function createIngest(db: Db, registry: ChannelRegistry, hooks: IngestHooks = {}) {
  const accounts: AccountCache = new Map();
  const shared: Shared = { saveReceipt: createReceiptWriter(db), inOrder: createInOrder() };
  return {
    /**
     * Applies every event in one stored webhook. `changed` and `received` can be passed in to keep what was
     * already saved when a later event fails.
     */
    ingest: (
      events: NormalizedEvent[],
      changed: IngestResult["changed"] = [],
      received: IngestResult["received"] = [],
    ) => createRun(db, registry, hooks, accounts, shared, changed, received).ingest(events),
  };
}

type Shared = {
  saveReceipt: ReturnType<typeof createReceiptWriter>;
  /** One customer's (or group's) messages are saved in the order they came. */
  inOrder: ReturnType<typeof createInOrder>;
};

function createRun(
  db: Db,
  registry: ChannelRegistry,
  hooks: IngestHooks,
  accounts: AccountCache,
  shared: Shared,
  /** What this webhook changed, for open inboxes. */
  changed: IngestResult["changed"],
  arrived: IngestResult["received"],
) {
  /** Calls for the AI agent found in this webhook. */
  const voiceAnswers: IngestResult["voiceAnswers"] = [];
  /** The list's preview, unless a newer message is already there (webhooks can arrive out of order). */
  const previewIfNewest = (at: Date, preview: MessagePreview) =>
    sql`case when ${schema.conversation.lastMessageAt} is null or ${schema.conversation.lastMessageAt} <= ${at.toISOString()}::timestamptz at time zone 'UTC' then ${JSON.stringify(preview)}::jsonb else ${schema.conversation.lastMessagePreview} end`;

  /** Files of a message stored earlier that were never fetched: a retried webhook queues them again. */
  async function waitingFiles(accountId: string, externalId: string) {
    const rows = await db
      .select({ id: schema.attachment.id })
      .from(schema.attachment)
      .innerJoin(schema.message, eq(schema.message.id, schema.attachment.messageId))
      .where(
        and(
          eq(schema.message.channelAccountId, accountId),
          eq(schema.message.externalId, externalId),
          eq(schema.attachment.status, "pending"),
          isNull(schema.attachment.fileId),
          isNull(schema.attachment.storageKey),
        ),
      );
    return rows.map((r) => r.id);
  }

  const touched = (
    c: { id: string; organizationId: string; branchId: string | null },
    messageId?: string,
    tick?: MessageTick | null,
  ) =>
    changed.push({
      organizationId: c.organizationId,
      event: messageId
        ? {
            type: "message.updated",
            conversationId: c.id,
            branchId: c.branchId,
            messageId,
            ...(tick ? { tick } : {}),
          }
        : { type: "conversation.updated", conversationId: c.id, branchId: c.branchId },
    });

  // Found channels are remembered briefly (a number can be disconnected); misses are never
  // remembered, so a number connected a moment ago is picked up straight away.
  const ACCOUNT_CACHE_MS = 30_000;

  async function findAccount(
    event: Exclude<
      NormalizedEvent,
      TemplateStatusEvent | TemplatePurposeEvent | TemplateQualityEvent | AccountHealthEvent
    >,
  ): Promise<Account | null> {
    const key = `${event.channel}:${event.accountExternalId}`;
    const cached = accounts.get(key);
    if (cached && cached.until > Date.now()) return cached.account;
    let [row] = await db
      .select()
      .from(schema.channelAccount)
      .where(
        and(
          eq(schema.channelAccount.type, event.channel),
          eq(schema.channelAccount.externalId, event.accountExternalId),
        ),
      )
      .limit(1);
    // Received directly (the business's MX points at SES): the email is to the inbox's own address,
    // which counts only once its domain passed the DKIM check, so nobody can claim someone else's mail.
    if (!row && event.channel === "email" && event.kind === "message.received")
      [row] = await db
        .select()
        .from(schema.channelAccount)
        .where(
          and(
            eq(schema.channelAccount.type, "email"),
            ne(schema.channelAccount.status, "disconnected"),
            sql`${schema.channelAccount.providerMeta}->>'fromAddress' = ${event.accountExternalId}`,
            sql`${schema.channelAccount.providerMeta}->>'domainStatus' = 'verified'`,
          ),
        )
        .orderBy(schema.channelAccount.createdAt)
        .limit(1);
    if (!row || row.status === "disconnected") {
      accounts.delete(key);
      return null;
    }
    accounts.set(key, { account: row, until: Date.now() + ACCOUNT_CACHE_MS });
    return row;
  }

  // Every number belongs to exactly one branch: its chats and contacts are that branch's.
  async function branchFor(account: Account): Promise<string> {
    return account.branchId;
  }

  /**
   * Finds or creates the contact identity, following a switch from phone-based id to BSUID. Contacts
   * belong to a branch, so the same customer writing to two branches' numbers is two contacts.
   */
  async function upsertIdentity(account: Account, from: ChannelIdentity): Promise<Identity> {
    const branchId = await branchFor(account);
    // WhatsApp user ids are per business portfolio; identities made before we knew it used the account id.
    const scope = identityScope(account.providerMeta, from.scope);
    const scopes = scope === from.scope ? [scope] : [scope, from.scope];
    const where = (externalId: string) =>
      and(
        eq(schema.contactIdentity.organizationId, account.organizationId),
        eq(schema.contactIdentity.branchId, branchId),
        eq(schema.contactIdentity.channelType, account.type),
        inArray(schema.contactIdentity.scope, scopes),
        eq(schema.contactIdentity.externalId, externalId),
      );

    let [identity] = await db.select().from(schema.contactIdentity).where(where(from.externalId)).limit(1);
    // Known before by phone only: the BSUID now takes over as the id.
    if (!identity && from.phone && from.phone !== from.externalId) {
      [identity] = await db.select().from(schema.contactIdentity).where(where(from.phone)).limit(1);
    }

    if (identity) {
      const changes = {
        scope,
        externalId: from.externalId,
        phone: from.phone ?? identity.phone,
        username: from.username ?? identity.username,
        profileName: from.profileName ?? identity.profileName,
      };
      if (Object.entries(changes).some(([k, v]) => identity[k as keyof typeof identity] !== v)) {
        await db
          .update(schema.contactIdentity)
          .set({ ...changes, updatedAt: new Date() })
          .where(eq(schema.contactIdentity.id, identity.id));
      }
      return identity;
    }

    // New customer: the contact and its identity are created together. If another worker created the
    // same identity a moment earlier, this transaction is rolled back so no empty contact is left behind.
    // Someone added by hand or imported with this number joins that contact instead of becoming a new one.
    // Email: the address is the id. Someone added with this email joins that contact.
    const email = account.type === "email" ? from.externalId : null;
    const [known] =
      from.phone || email
        ? await db
            .select({ id: schema.contact.id })
            .from(schema.contact)
            .where(
              and(
                eq(schema.contact.organizationId, account.organizationId),
                eq(schema.contact.branchId, branchId),
                email
                  ? sql`lower(${schema.contact.email}) = ${email}`
                  : eq(schema.contact.phone, from.phone ?? ""),
                detailsAreTheirs,
              ),
            )
            .limit(1)
        : [];
    const created = await db
      .transaction(async (tx) => {
        const contactId = known?.id ?? newId("contact");
        if (!known)
          await tx.insert(schema.contact).values({
            id: contactId,
            organizationId: account.organizationId,
            name: from.profileName,
            phone: from.phone ?? from.typed?.phone ?? null,
            email: email ?? from.typed?.email ?? null,
            branchId,
            ...(account.type === "webchat" ? { source: WEBSITE_VISITOR } : {}),
          });
        const [row] = await tx
          .insert(schema.contactIdentity)
          .values({
            id: newId("contactIdentity"),
            organizationId: account.organizationId,
            contactId,
            branchId,
            channelType: account.type,
            scope,
            externalId: from.externalId,
            phone: from.phone,
            username: from.username,
            profileName: from.profileName,
          })
          .onConflictDoNothing()
          .returning();
        if (!row) tx.rollback();
        return row;
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.message.toLowerCase().includes("rollback")) return undefined;
        throw err;
      });
    if (created) return created;
    const [existing] = await db.select().from(schema.contactIdentity).where(where(from.externalId)).limit(1);
    if (!existing) throw new Error("contact identity vanished");
    return existing;
  }

  async function upsertDirectConversation(
    account: Account,
    identity: { id: string; contactId: string },
    /** A conversation made by importing old phone-app chats starts closed, so the inbox isn't flooded. */
    opts: { closed?: boolean } = {},
  ) {
    const made = await db
      .insert(schema.conversation)
      .values({
        id: newId("conversation"),
        organizationId: account.organizationId,
        branchId: await branchFor(account),
        channelAccountId: account.id,
        kind: "direct",
        contactId: identity.contactId,
        contactIdentityId: identity.id,
        ...(opts.closed ? { status: "closed" as const } : {}),
      })
      .onConflictDoNothing()
      .returning({ id: schema.conversation.id });
    // Nobody closed it today: without this the database notes "now", and Today and Insights count it.
    if (opts.closed && made[0])
      await db
        .update(schema.conversation)
        .set({ closedAt: null })
        .where(eq(schema.conversation.id, made[0].id));
    const [row] = await db
      .select()
      .from(schema.conversation)
      .where(
        and(
          eq(schema.conversation.channelAccountId, account.id),
          eq(schema.conversation.kind, "direct"),
          eq(schema.conversation.contactIdentityId, identity.id),
        ),
      )
      .limit(1);
    if (!row) throw new Error("conversation vanished");
    return row;
  }

  /** The group a message or event belongs to. Created as a placeholder if the channel told us about it first. */
  async function findOrCreateGroup(account: Account, groupExternalId: string): Promise<Group> {
    const where = and(
      eq(schema.channelGroup.channelAccountId, account.id),
      eq(schema.channelGroup.externalId, groupExternalId),
    );
    const [found] = await db.select().from(schema.channelGroup).where(where).limit(1);
    if (found) return found;
    await db
      .insert(schema.channelGroup)
      .values({
        id: newId("group"),
        organizationId: account.organizationId,
        channelAccountId: account.id,
        branchId: account.branchId,
        externalId: groupExternalId,
        status: "active",
      })
      .onConflictDoNothing();
    const [row] = await db.select().from(schema.channelGroup).where(where).limit(1);
    if (!row) throw new Error("group vanished");
    return row;
  }

  async function upsertGroupConversation(account: Account, group: Group) {
    await db
      .insert(schema.conversation)
      .values({
        id: newId("conversation"),
        organizationId: account.organizationId,
        branchId: group.branchId ?? (await branchFor(account)),
        channelAccountId: account.id,
        kind: "group",
        groupId: group.id,
      })
      .onConflictDoNothing();
    const [row] = await db
      .select()
      .from(schema.conversation)
      .where(
        and(
          eq(schema.conversation.channelAccountId, account.id),
          eq(schema.conversation.kind, "group"),
          eq(schema.conversation.groupId, group.id),
        ),
      )
      .limit(1);
    if (!row) throw new Error("group conversation vanished");
    return row;
  }

  /** Marks people as in (or out of) a group and keeps the group's head count right. */
  async function setParticipants(
    group: Group,
    identities: Identity[],
    status: "active" | "left" | "removed",
    at: Date,
  ) {
    for (const identity of identities) {
      await db
        .insert(schema.groupParticipant)
        .values({
          id: newId("groupParticipant"),
          organizationId: group.organizationId,
          groupId: group.id,
          contactIdentityId: identity.id,
          status,
          joinedAt: at,
          leftAt: status === "active" ? null : at,
        })
        .onConflictDoUpdate({
          target: [schema.groupParticipant.groupId, schema.groupParticipant.contactIdentityId],
          set: status === "active" ? { status, leftAt: null } : { status, leftAt: at },
        });
    }
    await db
      .update(schema.channelGroup)
      .set({
        participantCount: sql`(select count(*) from ${schema.groupParticipant} where ${schema.groupParticipant.groupId} = ${group.id} and ${schema.groupParticipant.status} = 'active')`,
        updatedAt: new Date(),
      })
      .where(eq(schema.channelGroup.id, group.id));
  }

  /** Reply window length for a conversation on this channel (groups can differ from direct chats). */
  function windowHours(account: Account, kind: "direct" | "group") {
    const caps = registry.get(account.type)?.capabilities;
    return kind === "group" ? (caps?.groups?.replyWindowHours ?? null) : (caps?.replyWindowHours ?? null);
  }

  /** When the reply window closes after a customer message: never, on channels without one (email). */
  function windowAfter(account: Account, kind: "direct" | "group", at: Date) {
    const caps = registry.get(account.type)?.capabilities;
    const hours = windowHours(account, kind);
    if (hours !== null) return windowExpiresAt(at, hours);
    return caps && !caps.templatesOutsideWindow && kind === "direct" ? ALWAYS_OPEN : null;
  }

  async function messageIdByExternal(accountId: string, externalId: string | null) {
    if (!externalId) return null;
    const [row] = await db
      .select({ id: schema.message.id })
      .from(schema.message)
      .where(and(eq(schema.message.channelAccountId, accountId), eq(schema.message.externalId, externalId)))
      .limit(1);
    return row?.id ?? null;
  }

  /** What automations hear about a customer's message. */
  function inboundPayload(
    account: Account,
    conversation: { id: string; branchId: string | null; contactId: string | null },
    messageId: string,
    event: MessageReceived,
    sentAt: Date,
  ): InboundEventPayload {
    const c = event.content as {
      type: string;
      text?: string;
      caption?: string;
      title?: string;
      id?: string;
      kind?: string;
      payload?: string;
    };
    const said = saidIn(event);
    return {
      messageId,
      organizationId: account.organizationId,
      branchId: conversation.branchId,
      channelAccountId: account.id,
      conversationId: conversation.id,
      contactId: conversation.contactId ?? "",
      type: c.type,
      text: said,
      reply:
        c.type === "interactive" && (c.kind === "button_reply" || c.kind === "list_reply") && c.id
          ? { id: c.id, title: c.title ?? "" }
          : c.type === "button" && c.payload
            ? { id: c.payload, title: c.text ?? "" }
            : null,
      adId: adIdOf(event.context.adReferral),
      optOut: optOutOf(account, event),
      sentAt: sentAt.toISOString(),
      location:
        event.content.type === "location"
          ? {
              latitude: event.content.latitude,
              longitude: event.content.longitude,
              name: event.content.name,
              address: event.content.address,
            }
          : null,
    };
  }

  /**
   * The usual case in two questions to the database: a customer we know, unchanged, writing in a
   * one-to-one chat we have. The message, the chat, the contact, the file and what automations hear are
   * saved by one statement, together or not at all. Null when it isn't that case: received() does the rest.
   */
  async function receivedFast(
    account: Account,
    event: MessageReceived | ReactionEvent,
  ): Promise<string[] | null> {
    if (account.type === "email" || event.conversation.kind === "group") return null;
    const isReaction = event.kind === "reaction";
    // STOP and START change opt-outs too.
    if (!isReaction && optOutOf(account, event)) return null;
    const scope = identityScope(account.providerMeta, event.from.scope);
    const ci = schema.contactIdentity;
    const cv = schema.conversation;
    const [known] = await db
      .select({
        identityId: ci.id,
        contactId: ci.contactId,
        phone: ci.phone,
        username: ci.username,
        profileName: ci.profileName,
        conversation: {
          id: cv.id,
          organizationId: cv.organizationId,
          branchId: cv.branchId,
          contactId: cv.contactId,
        },
      })
      .from(ci)
      .innerJoin(
        cv,
        and(eq(cv.channelAccountId, account.id), eq(cv.contactIdentityId, ci.id), eq(cv.kind, "direct")),
      )
      .where(
        and(
          eq(ci.organizationId, account.organizationId),
          eq(ci.branchId, account.branchId),
          eq(ci.channelType, account.type),
          eq(ci.scope, scope),
          eq(ci.externalId, event.from.externalId),
        ),
      )
      .limit(1);
    if (!known) return null;
    const same = (now: string | null | undefined, before: string | null) => now == null || now === before;
    if (
      !same(event.from.phone, known.phone) ||
      !same(event.from.username, known.username) ||
      !same(event.from.profileName, known.profileName)
    )
      return null;

    const { conversation } = known;
    const sentAt = isReaction ? event.at : event.sentAt;
    const at = sql`${sentAt.toISOString()}::timestamptz at time zone 'utc'`;
    const id = newId("message");
    const content = isReaction
      ? {
          type: "reaction",
          emoji: event.emoji,
          targetExternalId: event.targetExternalId,
          targetMessageId: await messageIdByExternal(account.id, event.targetExternalId),
        }
      : { ...event.content, context: event.context, errors: event.errors };
    const type = isReaction ? "reaction" : event.content.type;
    const replyTo = isReaction ? null : event.context.replyToExternalId;
    const media =
      !isReaction && "media" in event.content && event.content.media.providerMediaId ? event.content : null;
    const window = windowAfter(account, "direct", sentAt);
    const preview = messagePreview(type, content as Record<string, unknown>, "inbound", null);
    const call =
      !isReaction && conversation.contactId
        ? (hooks.inboundCall?.(inboundPayload(account, conversation, id, event, sentAt)) ?? null)
        : null;
    const attachmentId = media ? newId("attachment") : null;

    const [saved] = await db.execute<{ id: string | null; heard: { error?: string } | null }>(sql`
      with stored as (
        insert into message (id, organization_id, conversation_id, channel_account_id, direction, sender_type,
          sender_identity_id, type, content, external_id, status, reply_to_message_id, forwarded, sent_at)
        values (${id}, ${account.organizationId}, ${conversation.id}, ${account.id}, 'inbound', 'contact',
          ${known.identityId}, ${type}, ${JSON.stringify(content)}::jsonb, ${event.externalId}, 'received',
          (select r.id from message r where r.channel_account_id = ${account.id} and r.external_id = ${replyTo}::text),
          ${!isReaction && event.context.forwarded}, ${at})
        on conflict do nothing
        returning id
      ), person as (
        update contact set last_message_at = greatest(last_message_at, ${at})
        where id = ${known.contactId} and exists (select 1 from stored)
      ), chat as (
        update conversation set
          status = 'open',
          snoozed_until = null,
          last_message_preview = case when last_message_at is null or last_message_at <= ${at}
            then ${JSON.stringify(preview)}::jsonb else last_message_preview end,
          last_message_at = greatest(last_message_at, ${at}),
          last_inbound_at = greatest(last_inbound_at, ${at}),
          window_expires_at = greatest(window_expires_at, ${window ? window.toISOString() : null}::timestamptz at time zone 'utc'),
          updated_at = now() at time zone 'utc'
        where id = ${conversation.id} and exists (select 1 from stored)
      ), file as (
        insert into attachment (id, organization_id, message_id, kind, mime_type, file_name, sha256, provider_media_id)
        select ${attachmentId}::text, ${account.organizationId}, stored.id, ${media?.type ?? ""}, ${media?.media.mimeType ?? null}::text,
          ${media?.media.fileName ?? null}::text, ${media?.media.sha256 ?? null}::text, ${media?.media.providerMediaId ?? null}::text
        from stored where ${attachmentId}::text is not null
      ), told as (
        select ${call ?? sql`null::jsonb`} as heard from stored
      )
      select (select id from stored) as id, (select heard from told) as heard`);
    // Already stored: a repeated webhook.
    if (!saved?.id) return waitingFiles(account.id, event.externalId);
    touched(conversation);
    if (!isReaction)
      arrived.push({
        organizationId: account.organizationId,
        conversationId: conversation.id,
        messageId: id,
      });
    if (saved.heard?.error)
      reportError(saved.heard.error, {
        area: "automations",
        orgId: account.organizationId,
        ids: { messageId: id },
        group: "missed a message",
      });
    if (call) hooks.afterInbound?.();
    return attachmentId ? [attachmentId] : [];
  }

  /** Stores an inbound message (or reaction). Returns attachment ids that need downloading. */
  async function received(account: Account, event: MessageReceived | ReactionEvent): Promise<string[]> {
    const fast = await receivedFast(account, event);
    if (fast) return fast;
    const identity = await upsertIdentity(account, event.from);
    const sentAt = event.kind === "reaction" ? event.at : event.sentAt;
    let conversation: typeof schema.conversation.$inferSelect;
    if (event.conversation.kind === "group") {
      const group = await findOrCreateGroup(account, event.conversation.groupExternalId);
      conversation = await upsertGroupConversation(account, group);
      // Anyone writing in the group is a participant, even if the join webhook has not arrived yet.
      await setParticipants(group, [identity], "active", sentAt);
    } else {
      conversation = await upsertDirectConversation(account, identity);
      // A new customer (or one whose name changed) is an ordinary one from here.
      const saved = await receivedFast(account, event);
      if (saved) return saved;
    }

    const isReaction = event.kind === "reaction";
    const content = isReaction
      ? {
          type: "reaction",
          emoji: event.emoji,
          targetExternalId: event.targetExternalId,
          targetMessageId: await messageIdByExternal(account.id, event.targetExternalId),
        }
      : { ...event.content, context: event.context, errors: event.errors };

    const replyToMessageId = isReaction
      ? null
      : await messageIdByExternal(account.id, event.context.replyToExternalId);
    const media =
      !isReaction && "media" in event.content && event.content.media.providerMediaId ? event.content : null;
    // An email's files (several per message).
    const emailFiles = !isReaction && event.content.type === "email" ? event.content.attachments : [];
    // Out-of-office replies and other automatic mail are kept, but don't reopen a closed conversation.
    const automatic = !isReaction && event.content.type === "email" && event.content.automatic;
    const window = windowAfter(account, event.conversation.kind, sentAt);

    // The message, the conversation update and the attachment are saved together or not at all,
    // so a retry after a failure redoes everything instead of seeing a "duplicate" and stopping.
    let heard = false;
    const saved = await db.transaction(async (tx) => {
      const id = newId("message");
      const inserted = await tx
        .insert(schema.message)
        .values({
          id,
          organizationId: account.organizationId,
          conversationId: conversation.id,
          channelAccountId: account.id,
          direction: "inbound",
          senderType: "contact",
          senderIdentityId: identity.id,
          type: isReaction ? "reaction" : event.content.type,
          content: content as Record<string, unknown>,
          externalId: event.externalId,
          status: "received",
          replyToMessageId,
          forwarded: !isReaction && event.context.forwarded,
          sentAt,
        })
        .onConflictDoNothing()
        .returning({ id: schema.message.id });
      if (!inserted.length) return null; // Already stored: a repeated webhook.
      touched(conversation);
      // The first email shows the business that forwarding works.
      if (account.type === "email" && !account.providerMeta.firstReceivedAt) {
        await tx
          .update(schema.channelAccount)
          .set({
            providerMeta: sql`${schema.channelAccount.providerMeta} || ${JSON.stringify({ firstReceivedAt: sentAt.toISOString() })}::jsonb`,
          } as never)
          .where(eq(schema.channelAccount.id, account.id));
        accounts.clear();
      }
      await tx
        .update(schema.contact)
        .set({ lastMessageAt: latest(schema.contact.lastMessageAt, sentAt) })
        .where(eq(schema.contact.id, identity.contactId));

      // "STOP" in a one-to-one chat opts them out of marketing on this channel; "START" undoes it.
      // (Email has unsubscribe links instead.)
      if (
        !isReaction &&
        event.conversation.kind !== "group" &&
        account.type !== "email" &&
        account.type !== "webchat"
      ) {
        const said =
          event.content.type === "text"
            ? event.content.text
            : event.content.type === "button"
              ? event.content.text
              : null;
        const reply = optOutReply(said);
        if (reply === "stop")
          await tx
            .insert(schema.contactOptOut)
            .values({
              id: newId("contactOptOut"),
              organizationId: account.organizationId,
              contactId: identity.contactId,
              channelAccountId: account.id,
              source: "reply",
            })
            .onConflictDoNothing();
        if (reply === "start")
          await tx
            .delete(schema.contactOptOut)
            .where(
              and(
                eq(schema.contactOptOut.contactId, identity.contactId),
                eq(schema.contactOptOut.channelAccountId, account.id),
              ),
            );
      }

      await tx
        .update(schema.conversation)
        .set({
          ...(automatic
            ? {}
            : {
                status: "open" as const,
                // The customer wrote: a snoozed conversation comes back now.
                snoozedUntil: null,
              }),
          lastMessageAt: latest(schema.conversation.lastMessageAt, sentAt),
          lastInboundAt: latest(schema.conversation.lastInboundAt, sentAt),
          ...(window ? { windowExpiresAt: latest(schema.conversation.windowExpiresAt, window) } : {}),
          lastMessagePreview: previewIfNewest(
            sentAt,
            messagePreview(
              isReaction ? "reaction" : event.content.type,
              content as Record<string, unknown>,
              "inbound",
              event.conversation.kind === "group" ? (identity.profileName ?? identity.phone) : null,
            ),
          ),
          updatedAt: new Date(),
        } as never)
        .where(eq(schema.conversation.id, conversation.id));

      // Automations hear about the message in the same transaction (Kairos rows commit with it).
      // An email only goes to the AI agent (automations don't run on email yet), and only when somebody
      // is waiting for an answer: not out-of-office replies, newsletters or no-reply addresses.
      const mayAnswer =
        !isReaction && event.content.type === "email"
          ? agentMayAnswer(event.content, event.from.externalId)
          : null;
      if (
        hooks.onInbound &&
        !isReaction &&
        event.conversation.kind !== "group" &&
        (account.type !== "email" || mayAnswer) &&
        conversation.contactId
      ) {
        heard = true;
        await hooks.onInbound(tx, {
          ...inboundPayload(account, conversation, id, event, sentAt),
          ...(mayAnswer && event.kind === "message.received" && event.content.type === "email"
            ? { email: mayAnswer, newTopic: !event.content.inReplyTo && !event.content.references.length }
            : {}),
        });
      }

      if (!isReaction && !automatic)
        arrived.push({
          organizationId: account.organizationId,
          conversationId: conversation.id,
          messageId: id,
        });
      // Automations and agents don't answer group chats, so a message there is always the team's.
      if (event.conversation.kind === "group" && !isReaction)
        changed.push({
          organizationId: account.organizationId,
          event: {
            type: "team.needed",
            conversationId: conversation.id,
            branchId: conversation.branchId,
            messageId: id,
          },
        });

      if (emailFiles.length) {
        const rows = emailFiles.map((f) => ({
          id: newId("attachment"),
          organizationId: account.organizationId,
          messageId: id,
          kind: fileKind(f.mimeType),
          mimeType: f.mimeType,
          fileName: f.fileName ?? (f.inline ? "picture" : "file"),
          sizeBytes: f.sizeBytes,
          sha256: f.sha256,
          providerMediaId: f.providerMediaId,
        }));
        await tx.insert(schema.attachment).values(rows);
        return rows.map((r) => r.id);
      }
      if (!media || !("media" in media)) return [];
      const attachmentId = newId("attachment");
      await tx.insert(schema.attachment).values({
        id: attachmentId,
        organizationId: account.organizationId,
        messageId: id,
        kind: media.type,
        mimeType: media.media.mimeType,
        fileName: media.media.fileName,
        sha256: media.media.sha256,
        providerMediaId: media.media.providerMediaId,
      });
      return [attachmentId];
    });
    if (heard) hooks.afterInbound?.();
    return saved ?? (await waitingFiles(account.id, event.externalId));
  }

  /**
   * An address can't be messaged any more (email: hard bounce, spam complaint, unsubscribe): the
   * contact is opted out of this channel account, so broadcasts skip them.
   */
  async function unreachable(account: Account, event: ContactUnreachableEvent) {
    const [person] = await db
      .select({ contactId: schema.contactIdentity.contactId })
      .from(schema.contactIdentity)
      .where(
        and(
          eq(schema.contactIdentity.organizationId, account.organizationId),
          eq(schema.contactIdentity.branchId, account.branchId),
          eq(schema.contactIdentity.channelType, account.type),
          eq(schema.contactIdentity.externalId, event.externalId),
        ),
      )
      .limit(1);
    const contactId =
      person?.contactId ??
      (
        await db
          .select({ id: schema.contact.id })
          .from(schema.contact)
          .where(
            and(
              eq(schema.contact.organizationId, account.organizationId),
              eq(schema.contact.branchId, account.branchId),
              sql`lower(${schema.contact.email}) = ${event.externalId}`,
            ),
          )
          .limit(1)
      )[0]?.id;
    if (!contactId) return;
    await db
      .insert(schema.contactOptOut)
      .values({
        id: newId("contactOptOut"),
        organizationId: account.organizationId,
        contactId,
        channelAccountId: account.id,
        source: event.reason,
      })
      .onConflictDoNothing();
  }

  /** A one-to-one message's receipt (see receipts.ts). False when its number isn't connected here. */
  async function receiptOf(event: MessageStatusEvent): Promise<boolean> {
    const account = await findAccount(event);
    if (!account) return false;
    const moved = await shared.saveReceipt({ accountId: account.id, event });
    if (moved)
      touched(
        { id: moved.conversationId, organizationId: moved.organizationId, branchId: moved.branchId },
        moved.messageId,
        moved.tick,
      );
    return true;
  }

  /**
   * A group message's receipt: moves the message forward, and the person's own receipt. Matched by
   * provider id, or by our own id echoed back.
   */
  async function status(account: Account, event: MessageStatusEvent) {
    const byExternal = and(
      eq(schema.message.channelAccountId, account.id),
      eq(schema.message.externalId, event.externalId),
    );
    let [row] = await db.select().from(schema.message).where(byExternal).limit(1);
    if (!row && event.ourMessageId) {
      [row] = await db
        .select()
        .from(schema.message)
        .where(
          and(eq(schema.message.id, event.ourMessageId), eq(schema.message.channelAccountId, account.id)),
        )
        .limit(1);
    }
    if (!row) return; // Sent from outside Relay (for example WhatsApp Manager): nothing to update.

    const next: StoredStatus = toStoredStatus(event.status);
    // Group messages: track each participant's delivery and read on its own.
    if (event.recipient.kind === "group" && event.recipient.participant) {
      const who = await upsertIdentity(account, event.recipient.participant);
      const mr = schema.messageReceipt;
      const arrived = next === "delivered" || next === "read" || next === "played";
      const seen = next === "read" || next === "played";
      await db
        .insert(mr)
        .values({
          id: newId("receipt"),
          organizationId: row.organizationId,
          messageId: row.id,
          contactIdentityId: who.id,
          status: next,
          ...(arrived ? { deliveredAt: event.at } : {}),
          ...(seen ? { readAt: event.at } : {}),
          ...(next === "failed" ? { failedAt: event.at, error: { errors: event.errors } } : {}),
        })
        .onConflictDoUpdate({
          target: [mr.messageId, mr.contactIdentityId],
          set: {
            status: next,
            // The first time each happened is kept.
            deliveredAt: sql`coalesce(${mr.deliveredAt}, excluded.delivered_at)`,
            readAt: sql`coalesce(${mr.readAt}, excluded.read_at)`,
            failedAt: sql`coalesce(excluded.failed_at, ${mr.failedAt})`,
            error: sql`coalesce(excluded.error, ${mr.error})`,
            updatedAt: new Date(),
          },
          setWhere: inArray(mr.status, statusesBefore(next)),
        });
    }
    const m = schema.message;
    const at = sql`${event.at.toISOString()}::timestamptz at time zone 'UTC'`;
    const stamp = {
      sent: {},
      delivered: { deliveredAt: event.at },
      read: { readAt: event.at, deliveredAt: sql`coalesce(${m.deliveredAt}, ${at})` },
      // A first play implies it was read; keep the earlier read time when there is one.
      played: {
        readAt: sql`coalesce(${m.readAt}, ${at})`,
        deliveredAt: sql`coalesce(${m.deliveredAt}, ${at})`,
      },
      failed: { failedAt: event.at },
    }[next as "sent" | "delivered" | "read" | "played" | "failed"];
    // The status now is checked by the update itself: receipts of one message arrive together and in
    // any order, and a "delivered" must never undo a "read" saved a moment earlier.
    const [moved] = await db
      .update(m)
      .set({
        status: next,
        externalId: sql`coalesce(${m.externalId}, ${event.externalId})`,
        ...stamp,
        ...(event.errors.length ? { error: { errors: event.errors } } : {}),
      })
      .where(and(eq(m.id, row.id), inArray(m.status, statusesBefore(next))))
      .returning({ id: m.id });
    // Nothing new, unless one group member's receipt changed.
    if (!moved && event.recipient.kind !== "group") return;
    await messageChanged(row);
  }

  async function messageChanged(row: { id: string; conversationId: string }) {
    const [c] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, row.conversationId))
      .limit(1);
    if (c) touched(c, row.id);
  }

  /** The customer changed their number or WhatsApp id: their identity keeps its history. */
  async function contactChanged(account: Account, event: ContactChangedEvent) {
    if (!event.previousExternalId || !event.newExternalId) return;
    await db
      .update(schema.contactIdentity)
      .set({ externalId: event.newExternalId, phone: event.newPhone ?? undefined, updatedAt: new Date() })
      .where(
        and(
          eq(schema.contactIdentity.organizationId, account.organizationId),
          eq(schema.contactIdentity.channelType, account.type),
          inArray(schema.contactIdentity.scope, [
            ...new Set([identityScope(account.providerMeta, event.scope), event.scope]),
          ]),
          eq(schema.contactIdentity.externalId, event.previousExternalId),
        ),
      );
  }

  /** A group we asked the channel to create, matched by our request id, or one we know by its id. */
  async function groupFor(account: Account, event: GroupEvent): Promise<Group | null> {
    const conditions = [
      event.requestId ? eq(schema.channelGroup.requestId, event.requestId) : undefined,
      event.groupExternalId ? eq(schema.channelGroup.externalId, event.groupExternalId) : undefined,
    ].filter(Boolean);
    if (!conditions.length) return null;
    const rows = await db
      .select()
      .from(schema.channelGroup)
      .where(and(eq(schema.channelGroup.channelAccountId, account.id), or(...conditions)));
    // Our own request wins over a placeholder made from an early message.
    const row = rows.find((r) => event.requestId && r.requestId === event.requestId) ?? rows[0];
    if (row) return row;
    // A group created outside Relay (for example in WhatsApp Manager) still gets a record.
    return event.groupExternalId ? findOrCreateGroup(account, event.groupExternalId) : null;
  }

  async function updateGroup(group: Group, set: Partial<typeof schema.channelGroup.$inferInsert>) {
    await db
      .update(schema.channelGroup)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(schema.channelGroup.id, group.id));
  }

  /** Applies a channel-agnostic group event. */
  async function groupEvent(account: Account, event: GroupEvent) {
    const group = await groupFor(account, event);
    if (!group) return;
    await applyGroupEvent(account, event, group);
    const [c] = await db
      .select()
      .from(schema.conversation)
      .where(and(eq(schema.conversation.kind, "group"), eq(schema.conversation.groupId, group.id)))
      .limit(1);
    if (c) touched(c);
  }

  async function applyGroupEvent(account: Account, event: GroupEvent, group: Group) {
    switch (event.kind) {
      case "group.created": {
        const externalId = event.groupExternalId ?? group.externalId;
        await db.transaction(async (tx) => {
          // A member's message can arrive before this confirmation and create a placeholder record
          // for the same group. Fold the placeholder into the group we asked for, then confirm it.
          if (externalId && group.externalId !== externalId) {
            const [placeholder] = await tx
              .select({ id: schema.channelGroup.id })
              .from(schema.channelGroup)
              .where(
                and(
                  eq(schema.channelGroup.channelAccountId, account.id),
                  eq(schema.channelGroup.externalId, externalId),
                ),
              )
              .limit(1);
            if (placeholder && placeholder.id !== group.id) {
              await tx
                .update(schema.conversation)
                .set({ groupId: group.id })
                .where(eq(schema.conversation.groupId, placeholder.id));
              await tx
                .update(schema.groupParticipant)
                .set({ groupId: group.id })
                .where(eq(schema.groupParticipant.groupId, placeholder.id));
              await tx
                .update(schema.groupJoinRequest)
                .set({ groupId: group.id })
                .where(eq(schema.groupJoinRequest.groupId, placeholder.id));
              await tx.delete(schema.channelGroup).where(eq(schema.channelGroup.id, placeholder.id));
            }
          }
          await tx
            .update(schema.channelGroup)
            .set({
              externalId,
              status: "active",
              statusReason: null,
              subject: event.subject ?? group.subject,
              description: event.description ?? group.description,
              inviteLink: event.inviteLink ?? group.inviteLink,
              joinApprovalMode: event.joinApprovalMode ?? group.joinApprovalMode,
              participantCount: sql`(select count(*) from ${schema.groupParticipant} where ${schema.groupParticipant.groupId} = ${group.id} and ${schema.groupParticipant.status} = 'active')`,
              updatedAt: new Date(),
            })
            .where(eq(schema.channelGroup.id, group.id));
        });
        await upsertGroupConversation(account, { ...group, externalId });
        return;
      }
      case "group.failed": {
        const reason =
          event.errors.map((e) => e.message ?? e.title ?? String(e.code)).join("; ") ||
          "The channel refused the request";
        await updateGroup(
          group,
          event.operation === "create"
            ? { status: "failed", statusReason: reason }
            : { statusReason: reason },
        );
        return;
      }
      case "group.deleted": {
        await updateGroup(group, { status: "deleted", deletedAt: event.at, inviteLink: null });
        await db
          .update(schema.conversation)
          .set({ status: "closed", windowExpiresAt: null, updatedAt: new Date() })
          .where(eq(schema.conversation.groupId, group.id));
        await db
          .update(schema.groupParticipant)
          .set({ status: "removed", leftAt: event.at })
          .where(
            and(eq(schema.groupParticipant.groupId, group.id), eq(schema.groupParticipant.status, "active")),
          );
        await updateGroup(group, { participantCount: 0 });
        return;
      }
      case "group.updated":
        await updateGroup(group, {
          ...(event.subject !== undefined ? { subject: event.subject } : {}),
          ...(event.description !== undefined ? { description: event.description } : {}),
          statusReason: event.errors.length
            ? event.errors.map((e) => e.message ?? e.title).join("; ")
            : group.statusReason,
        });
        return;
      case "group.suspended":
        await updateGroup(group, { status: "suspended" });
        return;
      case "group.restored":
        await updateGroup(group, { status: "active" });
        return;
      case "group.participants_added": {
        const identities = [];
        for (const p of event.participants) identities.push(await upsertIdentity(account, p));
        await setParticipants(group, identities, "active", event.at);
        // Anyone who joined had any pending request approved.
        if (identities.length) {
          await db
            .update(schema.groupJoinRequest)
            .set({ status: "approved", decidedAt: event.at })
            .where(
              and(
                eq(schema.groupJoinRequest.groupId, group.id),
                eq(schema.groupJoinRequest.status, "pending"),
                inArray(
                  schema.groupJoinRequest.contactIdentityId,
                  identities.map((i) => i.id),
                ),
              ),
            );
        }
        return;
      }
      case "group.participants_removed": {
        const identities = [];
        for (const p of event.participants) identities.push(await upsertIdentity(account, p));
        await setParticipants(
          group,
          identities,
          event.initiatedBy === "participant" ? "left" : "removed",
          event.at,
        );
        return;
      }
      case "group.join_requested": {
        const who = await upsertIdentity(account, event.participant);
        await db
          .insert(schema.groupJoinRequest)
          .values({
            id: newId("groupJoinRequest"),
            organizationId: group.organizationId,
            groupId: group.id,
            externalId: event.requestExternalId,
            contactIdentityId: who.id,
            createdAt: event.at,
          })
          .onConflictDoNothing();
        return;
      }
      case "group.join_request_withdrawn":
        await db
          .update(schema.groupJoinRequest)
          .set({ status: "withdrawn", decidedAt: event.at })
          .where(
            and(
              eq(schema.groupJoinRequest.groupId, group.id),
              eq(schema.groupJoinRequest.externalId, event.requestExternalId),
              eq(schema.groupJoinRequest.status, "pending"),
            ),
          );
        return;
    }
  }

  /**
   * A channel finished reviewing a template. Every channel copy with that id is updated (numbers that
   * share templates share the id).
   */
  async function templateReviewed(event: TemplateStatusEvent) {
    const decided = event.status === "ready" || event.status === "needs_changes";
    const rows = await db
      .update(schema.templateChannel)
      .set({
        status: event.status,
        reason: event.status === "ready" ? null : event.reason,
        error: null,
        ...(decided ? { decidedAt: event.at } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.templateChannel.externalId, event.templateExternalId))
      .returning({
        templateId: schema.templateChannel.templateId,
        organizationId: schema.templateChannel.organizationId,
      });
    const moved =
      event.status === "ready" || event.status === "paused"
        ? await followChannelPurpose(db, event.templateExternalId, event.purpose)
        : [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.templateId)) continue;
      seen.add(r.templateId);
      changed.push({
        organizationId: r.organizationId,
        event: {
          type: "template.updated",
          templateId: r.templateId,
          ...(moved.some((m) => m.templateId === r.templateId) ? { moved: true } : {}),
        },
      });
    }
  }

  /**
   * A number's quality flag or the daily limit changed: kept on the channel accounts of that business
   * account (and number), where broadcasts read it.
   */
  async function accountHealth(event: AccountHealthEvent) {
    const ca = schema.channelAccount;
    const accounts = await db
      .select({ id: ca.id, displayPhone: ca.displayPhone, providerMeta: ca.providerMeta })
      .from(ca)
      .where(and(eq(ca.type, event.channel), sql`${ca.providerMeta} ->> 'wabaId' = ${event.scope}`));
    for (const a of accounts) {
      if (event.phone && (a.displayPhone ?? "").replace(/\D/g, "") !== event.phone) continue;
      const meta = {
        ...a.providerMeta,
        ...(event.dailyLimit !== undefined ? { messagingLimit: event.dailyLimit } : {}),
        ...(event.quality !== undefined ? { qualityFlag: event.quality } : {}),
        healthAt: event.at.toISOString(),
      };
      await db.update(ca).set({ providerMeta: meta, updatedAt: new Date() }).where(eq(ca.id, a.id));
    }
  }

  /*
   * WhatsApp coexistence: the business keeps the WhatsApp Business app on its phone. Its old chats
   * arrive once as "history", its contacts as "contacts.synced", and every reply typed on the phone as
   * an "echo". Imported messages are marked (content.via) so they never count as unread, reopen a
   * conversation, or send notifications.
   */
  const historyStatus: Record<string, StoredStatus> = {
    read: "read",
    played: "read",
    delivered: "delivered",
    sent: "sent",
    pending: "sent",
    error: "failed",
  };

  async function phoneAppMessage(account: Account, event: PhoneAppMessageEvent): Promise<string[]> {
    if (!event.externalId) return [];
    const identity = await upsertIdentity(account, event.customer);
    const history = event.source === "history";
    const conversation = await upsertDirectConversation(account, identity, { closed: history });
    const via = history ? "phone_app_history" : "phone_app";
    const content = { ...event.content, via } as Record<string, unknown>;
    const media = "media" in event.content && event.content.media.providerMediaId ? event.content : null;
    const outbound = event.direction === "outbound";
    const hours = windowHours(account, "direct");
    const window = !outbound && hours !== null ? windowExpiresAt(event.sentAt, hours) : null;

    const saved = await db.transaction(async (tx) => {
      const id = newId("message");
      const inserted = await tx
        .insert(schema.message)
        .values({
          id,
          organizationId: account.organizationId,
          conversationId: conversation.id,
          channelAccountId: account.id,
          direction: event.direction,
          senderType: outbound ? "user" : "contact",
          senderIdentityId: outbound ? null : identity.id,
          type: event.content.type,
          content,
          externalId: event.externalId,
          status: outbound ? (historyStatus[event.status ?? ""] ?? "sent") : "received",
          sentAt: event.sentAt,
        })
        .onConflictDoNothing()
        .returning({ id: schema.message.id });
      if (!inserted.length) return null; // Already imported (history can repeat; echoes of our own sends too).
      touched(conversation);
      await tx
        .update(schema.contact)
        .set({ lastMessageAt: latest(schema.contact.lastMessageAt, event.sentAt) })
        .where(eq(schema.contact.id, identity.contactId));
      await tx
        .update(schema.conversation)
        .set({
          lastMessageAt: latest(schema.conversation.lastMessageAt, event.sentAt),
          ...(!outbound ? { lastInboundAt: latest(schema.conversation.lastInboundAt, event.sentAt) } : {}),
          ...(window ? { windowExpiresAt: latest(schema.conversation.windowExpiresAt, window) } : {}),
          lastMessagePreview: previewIfNewest(
            event.sentAt,
            messagePreview(event.content.type, content, event.direction, null),
          ),
          updatedAt: new Date(),
        } as never)
        .where(eq(schema.conversation.id, conversation.id));
      if (!media || !("media" in media)) return [];
      const attachmentId = newId("attachment");
      await tx.insert(schema.attachment).values({
        id: attachmentId,
        organizationId: account.organizationId,
        messageId: id,
        kind: media.type,
        mimeType: media.media.mimeType,
        fileName: media.media.fileName,
        sha256: media.media.sha256,
        providerMediaId: media.media.providerMediaId,
      });
      return [attachmentId];
    });
    return saved ?? (await waitingFiles(account.id, event.externalId));
  }

  /** Adds the phone app's contacts to the number's branch (removals are ignored: we never delete people). */
  async function contactsSynced(account: Account, event: ContactsSyncedEvent) {
    let added = 0;
    for (const c of event.contacts) {
      if (c.action !== "add") continue;
      const identity = await upsertIdentity(account, {
        ...c.identity,
        profileName: c.fullName ?? c.identity.profileName,
      });
      if (c.fullName)
        await db
          .update(schema.contact)
          .set({ name: c.fullName, updatedAt: new Date() })
          .where(
            and(eq(schema.contact.id, identity.contactId), sql`coalesce(${schema.contact.name}, '') = ''`),
          );
      added++;
    }
    await setCoexistence(account.id, "contacts", { status: "done", imported: added });
  }

  /** History import progress: importing → done at 100, or declined when the business said no. */
  async function historyProgress(account: Account, event: HistoryProgressEvent) {
    if (event.errors.some((e) => e.code === 2593109)) {
      await setCoexistence(account.id, "history", {
        status: "declined",
        error: "The business turned off chat history sharing.",
      });
      return;
    }
    const ca = schema.channelAccount;
    const path = sql`'{coexistence,history}'`;
    const progress = event.progress ?? 0;
    await db
      .update(ca)
      .set({
        providerMeta: sql`jsonb_set(${ca.providerMeta}, ${path}, coalesce(${ca.providerMeta} #> ${path}, '{}'::jsonb) || jsonb_build_object(
          -- Chunks are processed in parallel: once any reached 100, the import stays done.
          'status', case when ${progress}::int >= 100 or coalesce(${ca.providerMeta} #>> '{coexistence,history,status}', '') = 'done'
            or coalesce((${ca.providerMeta} #>> '{coexistence,history,progress}')::int, 0) >= 100 then 'done' else 'importing' end,
          'progress', greatest(coalesce((${ca.providerMeta} #>> '{coexistence,history,progress}')::int, 0), ${progress}::int),
          'imported', coalesce((${ca.providerMeta} #>> '{coexistence,history,imported}')::int, 0) + ${event.messages}::int,
          'updatedAt', ${new Date().toISOString()}::text
        ), true)`,
        updatedAt: new Date(),
      } as never)
      .where(and(eq(ca.id, account.id), sql`${ca.providerMeta} ? 'coexistence'`));
  }

  async function setCoexistence(
    channelId: string,
    key: "contacts" | "history",
    patch: Record<string, unknown>,
  ) {
    const ca = schema.channelAccount;
    const path = sql.raw(`'{coexistence,${key}}'`);
    await db
      .update(ca)
      .set({
        providerMeta: sql`jsonb_set(${ca.providerMeta}, ${path}, coalesce(${ca.providerMeta} #> ${path}, '{}'::jsonb) || ${JSON.stringify({ ...patch, updatedAt: new Date().toISOString() })}::jsonb, true)`,
        updatedAt: new Date(),
      } as never)
      .where(and(eq(ca.id, channelId), sql`${ca.providerMeta} ? 'coexistence'`));
  }

  /**
   * Account news from Meta, matched to channels by business account (and number when given):
   * the business removed Relay or left the platform → disconnected and its broadcasts paused;
   * restrictions → a warning on the channel; display name and username decisions → kept.
   */
  async function accountUpdate(event: AccountEvent) {
    const ca = schema.channelAccount;
    const rows = await db
      .select({ id: ca.id, displayPhone: ca.displayPhone, externalId: ca.externalId, status: ca.status })
      .from(ca)
      .where(and(eq(ca.type, event.channel), sql`${ca.providerMeta} ->> 'wabaId' = ${event.scope}`));
    const data = event.data;
    const phoneOf = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");
    const forPhone = (digits: string) =>
      rows.filter((r) => !digits || (r.displayPhone ?? "").replace(/\D/g, "") === digits);
    const at = new Date().toISOString();
    const patchMeta = (id: string, patch: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      db
        .update(ca)
        .set({
          providerMeta: sql`${ca.providerMeta} || ${JSON.stringify(patch)}::jsonb`,
          updatedAt: new Date(),
          ...extra,
        } as never)
        .where(eq(ca.id, id));

    if (event.field === "account_update") {
      const what = typeof data.event === "string" ? data.event.toUpperCase() : "";
      const accountEvent = {
        event: what,
        at,
        detail: JSON.stringify(data.disconnection_info ?? data.restriction_info ?? data.violation_info ?? ""),
      };
      const gone = ["PARTNER_REMOVED", "ACCOUNT_OFFBOARDED", "ACCOUNT_DELETED", "PARTNER_APP_UNINSTALLED"];
      const warn: Record<string, string> = {
        ACCOUNT_RESTRICTION: "Meta restricted this WhatsApp account. Check WhatsApp Manager.",
        ACCOUNT_VIOLATION:
          "Meta reported a policy violation on this WhatsApp account. Check WhatsApp Manager.",
        DISABLED_UPDATE: "Meta disabled this WhatsApp account. Check WhatsApp Manager.",
        ACCOUNT_RECONNECTED:
          "The number was reconnected in the WhatsApp Business app. Reconnect it in Relay to keep messaging.",
      };
      for (const r of rows) {
        if (gone.includes(what)) {
          if (r.status === "disconnected") continue;
          await patchMeta(
            r.id,
            { accountEvent },
            {
              status: "disconnected",
              statusReason:
                what === "ACCOUNT_OFFBOARDED"
                  ? "The business disconnected this number in the WhatsApp Business app."
                  : "The business removed Relay's access to this WhatsApp account in Meta.",
            },
          );
          await db
            .update(schema.broadcast)
            .set({
              status: "paused",
              pauseReason: "The WhatsApp number was disconnected",
              updatedAt: new Date(),
            } as never)
            .where(
              and(
                eq(schema.broadcast.channelAccountId, r.id),
                inArray(schema.broadcast.status, ["sending", "scheduled", "preparing"]),
              ),
            );
        } else if (warn[what]) {
          await patchMeta(
            r.id,
            { accountEvent },
            {
              statusReason: warn[what],
              ...(what === "ACCOUNT_RECONNECTED" || what === "DISABLED_UPDATE" ? { status: "error" } : {}),
            },
          );
        } else if (what) {
          await patchMeta(r.id, { accountEvent });
        }
        accounts.delete(`${event.channel}:${r.externalId}`);
      }
      return;
    }
    if (event.field === "phone_number_name_update") {
      const decision = typeof data.decision === "string" ? data.decision.toUpperCase() : null;
      for (const r of forPhone(phoneOf(data.display_phone_number))) {
        await patchMeta(
          r.id,
          {
            nameStatus: decision,
            ...(decision === "APPROVED" && typeof data.requested_verified_name === "string"
              ? { verifiedName: data.requested_verified_name }
              : {}),
          },
          decision === "APPROVED" && typeof data.requested_verified_name === "string"
            ? { displayName: data.requested_verified_name }
            : {},
        );
      }
      return;
    }
    if (event.field === "business_username_updates") {
      const username = typeof data.username === "string" ? data.username : null;
      for (const r of forPhone(phoneOf(data.display_phone_number))) await patchMeta(r.id, { username });
    }
    // Anything else stays in webhook_event only.
  }

  /** The customer edited or deleted a message they sent: the stored message follows, like WhatsApp. */
  async function editedOrRevoked(account: Account, event: MessageEditedEvent | MessageRevokedEvent) {
    const [row] = await db
      .select()
      .from(schema.message)
      .where(
        and(
          eq(schema.message.channelAccountId, account.id),
          eq(schema.message.externalId, event.targetExternalId),
        ),
      )
      .limit(1);
    if (!row) return; // Not in Relay (older than the connection): nothing to change.
    const old = row.content as Record<string, unknown>;
    const content =
      event.kind === "message.edited"
        ? {
            ...event.content,
            edited: true,
            editedAt: event.at.toISOString(),
            previous: old.text ?? old.caption ?? null,
          }
        : { type: row.type, deleted: true, deletedAt: event.at.toISOString() };
    await db.update(schema.message).set({ content }).where(eq(schema.message.id, row.id));
    await messageChanged(row);
  }

  /** Tells open inboxes a call changed (they ring on "ringing" and stop on anything else). */
  function callChanged(row: typeof schema.call.$inferSelect) {
    changed.push({
      organizationId: row.organizationId,
      event: {
        type: "call.updated",
        conversationId: row.conversationId,
        branchId: row.branchId,
        channelId: row.channelAccountId,
        callId: row.id,
        status: row.status,
        direction: row.direction,
      },
    });
  }

  /**
   * A customer is calling: the call and its entry in the chat are stored together, and every teammate
   * who can reply in that chat is told it is ringing. A call that reaches us late (a backlog or a
   * retry) is past answering, so it is stored as missed instead of ringing.
   */
  async function callConnect(account: Account, event: CallConnectEvent) {
    if (event.direction === "outbound") return outboundAnswered(account, event);
    const identity = await upsertIdentity(account, event.customer);
    const conversation = await upsertDirectConversation(account, identity);
    const late = Date.now() - event.at.getTime() > CALL_ANSWER_MS;
    const hours = windowHours(account, "direct");
    const window = hours === null ? null : windowExpiresAt(event.at, hours);
    const status = late || !event.session ? ("missed" as const) : ("ringing" as const);

    const row = await db.transaction(async (tx) => {
      const callId = newId("call");
      const messageId = newId("message");
      const content = {
        type: "call",
        callId,
        direction: "inbound",
        status,
        durationSec: null,
        answeredBy: null,
      };
      // The chat entry first (the call points at it); its provider id makes a repeat a no-op.
      const fresh = await tx
        .insert(schema.message)
        .values({
          id: messageId,
          organizationId: account.organizationId,
          conversationId: conversation.id,
          channelAccountId: account.id,
          direction: "inbound",
          senderType: "contact",
          senderIdentityId: identity.id,
          type: "call",
          content,
          externalId: event.callId,
          status: "received",
          sentAt: event.at,
        })
        .onConflictDoNothing()
        .returning({ id: schema.message.id });
      if (!fresh.length) return null; // Already stored: a repeated webhook.
      const [inserted] = await tx
        .insert(schema.call)
        .values({
          id: callId,
          organizationId: account.organizationId,
          branchId: conversation.branchId ?? account.branchId,
          channelAccountId: account.id,
          conversationId: conversation.id,
          contactId: identity.contactId,
          messageId,
          externalId: event.callId,
          direction: "inbound",
          status,
          offerSdp: status === "ringing" ? (event.session?.sdp ?? null) : null,
          ringingAt: event.at,
          ...(status === "missed" ? { endedAt: event.at } : {}),
        })
        .onConflictDoNothing()
        .returning();
      if (!inserted) return null;
      await tx
        .update(schema.contact)
        .set({ lastMessageAt: latest(schema.contact.lastMessageAt, event.at) })
        .where(eq(schema.contact.id, identity.contactId));
      // A call opens (or refreshes) the reply window, picked up or not.
      await tx
        .update(schema.conversation)
        .set({
          status: "open",
          snoozedUntil: null,
          lastMessageAt: latest(schema.conversation.lastMessageAt, event.at),
          lastInboundAt: latest(schema.conversation.lastInboundAt, event.at),
          ...(window ? { windowExpiresAt: latest(schema.conversation.windowExpiresAt, window) } : {}),
          lastMessagePreview: messagePreview("call", content, "inbound"),
          updatedAt: new Date(),
        })
        .where(eq(schema.conversation.id, conversation.id));
      return inserted;
    });
    if (!row) return;
    touched(conversation);
    callChanged(row);
    if (status === "ringing") await agentPicksUp(row);
    console.info(
      `[calls] ${row.id} ${status} for ${account.id}, ${Date.now() - event.at.getTime()} ms after the customer called`,
    );
  }

  /** A call on this channel by the provider's id, or by our own id echoed back (calls we placed). */
  async function findCall(account: Account, callId: string, ourCallId: string | null) {
    const c = schema.call;
    const [row] = await db
      .select()
      .from(c)
      .where(
        and(
          eq(c.channelAccountId, account.id),
          ourCallId ? or(eq(c.externalId, callId), eq(c.id, ourCallId)) : eq(c.externalId, callId),
        ),
      )
      .limit(1);
    return row;
  }

  /** Writes a call's state into its chat entry (and the chat list, while it is the newest thing). */
  async function settleCallMessage(row: typeof schema.call.$inferSelect) {
    if (!row.messageId) return;
    const [msg] = await db
      .select({ content: schema.message.content, sentAt: schema.message.sentAt })
      .from(schema.message)
      .where(eq(schema.message.id, row.messageId))
      .limit(1);
    const content = {
      ...(msg?.content ?? {}),
      type: "call",
      status: row.status,
      durationSec: row.durationSec,
    };
    await db.update(schema.message).set({ content }).where(eq(schema.message.id, row.messageId));
    if (msg)
      await db
        .update(schema.conversation)
        .set({ lastMessagePreview: messagePreview("call", content, row.direction), updatedAt: new Date() })
        .where(
          and(
            eq(schema.conversation.id, row.conversationId),
            sql`${schema.conversation.lastMessageAt} <= ${msg.sentAt.toISOString()}::timestamp`,
          ),
        );
    await messageChanged({ id: row.messageId, conversationId: row.conversationId });
  }

  /**
   * The customer picked up a call we placed: their answer (SDP) is kept for the caller's browser,
   * which finishes the connection when it hears the call is active.
   */
  async function outboundAnswered(account: Account, event: CallConnectEvent) {
    const row = await findCall(account, event.callId, event.ourCallId);
    if (row?.direction !== "outbound") return;
    if (row.status !== "ringing" && row.status !== "connecting") return; // already settled or repeated
    const [updated] = await db
      .update(schema.call)
      .set({
        status: "active",
        externalId: event.callId,
        answerSdp: event.session?.type === "answer" ? event.session.sdp : null,
        answeredAt: event.at,
        startedAt: event.at,
        updatedAt: new Date(),
      })
      .where(and(eq(schema.call.id, row.id), inArray(schema.call.status, ["ringing", "connecting"])))
      .returning();
    if (!updated) return;
    await settleCallMessage(updated);
    callChanged(updated);
  }

  /** Progress of a call we placed: their phone rings (told to the caller), or they declined. */
  async function callStatus(account: Account, event: CallStatusEvent) {
    const row = await findCall(account, event.callId, event.ourCallId);
    if (row?.direction !== "outbound") return;
    if (event.status === "ringing") {
      if (row.status === "ringing") callChanged(row);
      return;
    }
    if (event.status !== "rejected" || (row.status !== "ringing" && row.status !== "connecting")) return;
    const [updated] = await db
      .update(schema.call)
      .set({ status: "rejected", endedAt: event.at, updatedAt: new Date() })
      .where(eq(schema.call.id, row.id))
      .returning();
    if (!updated) return;
    await settleCallMessage(updated);
    callChanged(updated);
  }

  /**
   * WhatsApp finished recording a call: the audio becomes a file on the call's chat entry, downloaded
   * by the usual media job (WhatsApp keeps it 7 days). A repeated webhook adds nothing.
   */
  async function callRecording(account: Account, event: CallRecordingEvent): Promise<string[]> {
    const call = await findCall(account, event.callId, event.ourCallId);
    if (!call?.messageId) return [];
    const a = schema.attachment;
    const [known] = await db
      .select({ id: a.id })
      .from(a)
      .where(and(eq(a.messageId, call.messageId), eq(a.providerMediaId, event.media.providerMediaId)))
      .limit(1);
    if (known) return [];
    const id = newId("attachment");
    await db.insert(a).values({
      id,
      organizationId: call.organizationId,
      messageId: call.messageId,
      kind: "audio",
      mimeType: event.media.mimeType ?? "audio/ogg",
      fileName: "call-recording.ogg",
      sha256: event.media.sha256,
      providerMediaId: event.media.providerMediaId,
    });
    await messageChanged({ id: call.messageId, conversationId: call.conversationId });
    return [id];
  }

  /**
   * The branch's AI agent answers calls when it's live and its "Answer WhatsApp calls" isn't off: at
   * once ("always"), or after the team's browsers rang for a while ("no_answer"). Independent of
   * whether it answers unclaimed chats. Hours and credits are checked again when it picks up.
   */
  async function agentPicksUp(call: typeof schema.call.$inferSelect) {
    const a = schema.aiAgent;
    const [agent] = await db
      .select({ id: a.id, answerCalls: a.answerCalls })
      .from(a)
      .where(
        and(
          eq(a.organizationId, call.organizationId),
          eq(a.branchId, call.branchId),
          eq(a.status, "live"),
          ne(a.answerCalls, "off"),
        ),
      )
      .limit(1);
    if (!agent) return;
    voiceAnswers.push({
      callId: call.id,
      agentId: agent.id,
      delayMs: agent.answerCalls === "always" ? 0 : AGENT_PICKUP_DELAY_MS,
    });
  }

  /** A call ended: talked (with its length), missed, declined or failed. Safe to apply twice. */
  async function callTerminate(account: Account, event: CallTerminateEvent) {
    const row = await findCall(account, event.callId, event.ourCallId);
    // The AI agent is on this call: the customer hung up, so its bridge closes (and saves the call).
    if (row) liveBridges.get(row.id)?.stop("customer_hung_up");
    if (!row) return; // Its start never reached us (calling switched on mid-call, or another app's call).
    const talked = event.startedAt !== null || row.status === "active" || row.status === "connecting";
    // Already settled on our side (declined, or hung up from Relay): keep it, fill in Meta's times.
    const settled =
      row.status === "ended" ||
      row.status === "missed" ||
      row.status === "rejected" ||
      row.status === "failed";
    const status = settled
      ? row.status
      : row.status === "rejected" || row.status === "missed"
        ? row.status
        : talked
          ? event.startedAt === null && event.outcome === "failed"
            ? ("failed" as const)
            : ("ended" as const)
          : event.outcome === "failed"
            ? ("failed" as const)
            : ("missed" as const);
    const durationSec =
      event.durationSec ??
      (talked && row.answeredAt
        ? Math.max(0, Math.round((event.at.getTime() - row.answeredAt.getTime()) / 1000))
        : null);
    const [updated] = await db
      .update(schema.call)
      .set({
        status,
        offerSdp: null,
        startedAt: event.startedAt ?? row.startedAt ?? (talked ? row.answeredAt : null),
        endedAt: event.endedAt ?? row.endedAt ?? event.at,
        durationSec: status === "ended" ? (event.durationSec ?? row.durationSec ?? durationSec) : null,
        ...(event.errors.length ? { error: { errors: event.errors } } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.call.id, row.id))
      .returning();
    if (!updated) return;
    await settleCallMessage(updated);
    callChanged(updated);
  }

  async function ingest(events: NormalizedEvent[]): Promise<IngestResult> {
    const result: IngestResult = {
      events: events.length,
      unrouted: 0,
      media: [],
      changed,
      received: arrived,
      transcripts: [],
      voiceAnswers,
    };
    // Receipts are saved in groups, so a webhook with a hundred of them must not wait for each in turn.
    const receipts: Promise<void>[] = [];
    for (const event of events) {
      if (event.kind === "message.status" && event.recipient.kind !== "group") {
        const saved = receiptOf(event).then((known) => {
          if (!known) result.unrouted++;
        });
        // Awaited below; until then a failure isn't an unhandled one.
        saved.catch(() => {});
        receipts.push(saved);
        continue;
      }
      // Anything else sees the receipts before it.
      if (receipts.length) await Promise.all(receipts.splice(0));
      if (event.kind === "message.received" || event.kind === "reaction") {
        const from =
          event.conversation.kind === "group" ? event.conversation.groupExternalId : event.from.externalId;
        await shared.inOrder(`${event.channel}:${event.accountExternalId}:${from}`, async () => {
          const account = await findAccount(event);
          if (account) result.media.push(...(await received(account, event)));
          else result.unrouted++;
        });
        continue;
      }
      if (event.kind === "template.status_changed") {
        await templateReviewed(event);
        continue;
      }
      if (event.kind === "template.purpose_changed") {
        const news = [
          ...(await followChannelPurpose(db, event.templateExternalId, event.purpose)),
          ...(event.next ? await planChannelPurpose(db, event.templateExternalId, event.next) : []),
        ];
        for (const t of news)
          changed.push({
            organizationId: t.organizationId,
            event: { type: "template.updated", templateId: t.templateId, moved: true },
          });
        continue;
      }
      if (event.kind === "template.quality_changed") {
        // Broadcasts read this (a RED template pauses them).
        await db
          .update(schema.templateChannel)
          .set({ quality: event.quality, updatedAt: new Date() })
          .where(eq(schema.templateChannel.externalId, event.templateExternalId));
        continue;
      }
      if (event.kind === "account.health") {
        await accountHealth(event);
        continue;
      }
      // Account news is about the business account; some carry no phone number id.
      if (event.kind === "account.update" && (!event.accountExternalId || event.field !== "errors")) {
        await accountUpdate(event);
        continue;
      }
      const account = await findAccount(event);
      if (!account) {
        result.unrouted++;
        continue;
      }
      if (event.kind === "contact.unreachable") await unreachable(account, event);
      else if (event.kind === "message.status") await status(account, event);
      else if (event.kind === "contact.changed") await contactChanged(account, event);
      else if (event.kind === "message.edited" || event.kind === "message.revoked")
        await editedOrRevoked(account, event);
      else if (event.kind === "message.phone_app")
        result.media.push(...(await phoneAppMessage(account, event)));
      else if (event.kind === "contacts.synced") await contactsSynced(account, event);
      else if (event.kind === "history.progress") await historyProgress(account, event);
      else if (event.kind === "call.connect") await callConnect(account, event);
      else if (event.kind === "call.terminate") await callTerminate(account, event);
      else if (event.kind === "call.status") await callStatus(account, event);
      else if (event.kind === "call.recording") result.media.push(...(await callRecording(account, event)));
      else if (event.kind === "call.transcript") {
        const call = await findCall(account, event.callId, event.ourCallId);
        if (call)
          result.transcripts.push({ callId: call.id, providerMediaId: event.document.providerMediaId });
      } else if (event.kind.startsWith("group.")) await groupEvent(account, event as GroupEvent);
      // account.update with errors only: kept in webhook_event.
    }
    await Promise.all(receipts);
    return result;
  }

  return { ingest };
}

/** The words of a customer's message: typed, tapped, or under a photo. */
function saidIn(event: MessageReceived): string {
  if (event.content.type === "email")
    return [event.content.subject, event.content.text].filter(Boolean).join("\n");
  const c = event.content as { type: string; text?: string; caption?: string; title?: string };
  if (c.type === "text" || c.type === "button") return c.text ?? "";
  return (c.type === "interactive" ? c.title : c.caption) ?? "";
}

/**
 * "STOP" and "START", where they mean marketing. Nothing is ever sent first on a website chat, and
 * marketing emails have unsubscribe links instead.
 */
const optOutOf = (account: Account, event: MessageReceived) =>
  account.type === "webchat" || account.type === "email" ? null : optOutReply(saidIn(event));

/** The ad id of a click-to-WhatsApp referral (Meta's source_id). */
function adIdOf(referral: Record<string, unknown> | null): string | null {
  const id = referral?.source_id;
  return typeof id === "string" && id ? id : null;
}

/** Where an email file shows in the chat: pictures and videos inline, everything else as a file. */
function fileKind(mimeType: string | null): "image" | "video" | "audio" | "document" {
  const m = (mimeType ?? "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "document";
}
