import { type Publisher, publishInboxEvent } from "@relay/core";
import { createBatcher } from "@relay/core/batch";
import { type createDb, eq, inArray, schema, sql } from "@relay/db";
import type { Job, Queue } from "bullmq";
import type { TellPhones } from "../push/news";
import { createIngest, type InboundCall, type InboundHook, type IngestResult } from "./ingest";
import { channels } from "./registry";

type Db = ReturnType<typeof createDb>["db"];
export type WebhookJob = { eventId: string };
/** download: a customer file ({attachmentId}); call-transcript / call-summary: a recorded call ({callId}). */
export type MediaJob = { attachmentId?: string; callId?: string; providerMediaId?: string; agentId?: string };

/**
 * Processes one stored webhook: parse, ingest, queue media downloads, and record the outcome on the
 * webhook_event row. Throwing makes the queue retry; the raw event stays stored for replay.
 */
export function createWebhookProcessor({
  db,
  mediaQueue,
  redis,
  onInbound,
  inboundCall,
  afterInbound,
  tellPhones,
}: {
  db: Db;
  mediaQueue: Queue<MediaJob>;
  redis: Publisher;
  onInbound?: InboundHook;
  inboundCall?: InboundCall;
  afterInbound?: () => void;
  tellPhones?: TellPhones;
}) {
  const { ingest } = createIngest(db, channels(), { onInbound, inboundCall, afterInbound });

  // Many webhooks are worked on at once: they are read, and marked done, in groups.
  const load = createBatcher(
    async (ids: string[]) => {
      const rows = await db.select().from(schema.webhookEvent).where(inArray(schema.webhookEvent.id, ids));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id) => byId.get(id) ?? null);
    },
    { max: 50 },
  );
  const markDone = createBatcher(async (done: { id: string; unrouted: boolean }[]) => {
    await db.execute(sql`
      update webhook_event w set processed_at = now() at time zone 'utc', attempts = w.attempts + 1,
        error = null, unrouted = d.unrouted
      from jsonb_to_recordset(${JSON.stringify(done)}::jsonb) as d(id text, unrouted boolean)
      where w.id = d.id`);
    return done;
  });

  /** Tells open inboxes, once per conversation and kind of change. */
  async function announce(changed: IngestResult["changed"]) {
    const seen = new Set<string>();
    for (const { organizationId, event: change } of changed) {
      const key = JSON.stringify(change);
      if (seen.has(key)) continue;
      seen.add(key);
      await publishInboxEvent(redis, organizationId, change);
    }
  }

  /** Tells the team's phones about new customer messages, and which of them only the team will answer. */
  async function notify(received: IngestResult["received"], changed: IngestResult["changed"]) {
    if (!tellPhones) return;
    for (const r of received) await tellPhones({ ...r, why: "message" });
    for (const { organizationId, event } of changed)
      if (event.type === "team.needed")
        await tellPhones({
          organizationId,
          conversationId: event.conversationId,
          messageId: event.messageId,
          why: "needed",
        });
      else if (event.type === "call.updated" && event.direction === "inbound" && event.status === "ringing")
        await tellPhones({
          organizationId,
          conversationId: event.conversationId,
          messageId: null,
          why: "call",
          callId: event.callId,
        });
  }

  return async function processWebhook(job: Job<WebhookJob>) {
    const event = await load(job.data.eventId);
    if (!event) return;
    const changed: IngestResult["changed"] = [];
    const received: IngestResult["received"] = [];
    try {
      // Some webhooks only point at their content (SES: the email in S3). Fetch it once and keep it on
      // the stored event, so a replay needs nothing from the provider.
      let payload = event.payload;
      const prepared = await channels().prepare(event.provider, payload);
      if (prepared) {
        payload = prepared;
        await db
          .update(schema.webhookEvent)
          .set({ payload: prepared as Record<string, unknown> })
          .where(eq(schema.webhookEvent.id, event.id));
      }
      const result = await ingest(channels().parse(event.provider, payload), changed, received);
      // The AI agent picks up: now, or after the team's browsers rang a while.
      for (const v of result.voiceAnswers) {
        await mediaQueue.add(
          "voice-answer",
          { callId: v.callId, agentId: v.agentId },
          {
            jobId: `voice_${v.callId}`,
            delay: v.delayMs,
            attempts: 1,
            removeOnComplete: true,
            removeOnFail: 100,
          },
        );
      }
      for (const t of result.transcripts) {
        await mediaQueue.add(
          "call-transcript",
          { callId: t.callId, providerMediaId: t.providerMediaId },
          {
            jobId: `transcript_${t.callId}`,
            attempts: 5,
            backoff: { type: "exponential", delay: 5_000 },
            removeOnComplete: true,
            removeOnFail: { age: 7 * 24 * 60 * 60 },
          },
        );
      }
      for (const attachmentId of result.media) {
        await mediaQueue.add(
          "download",
          { attachmentId },
          {
            jobId: attachmentId,
            attempts: 5,
            backoff: { type: "exponential", delay: 5_000 },
            removeOnComplete: true,
            removeOnFail: { age: 7 * 24 * 60 * 60 },
          },
        );
      }
      await markDone({ id: event.id, unrouted: result.unrouted > 0 });
      await announce(changed);
      await notify(received, changed);
    } catch (err) {
      // What was saved before the failure is shown now: the retry finds it stored and says nothing.
      await announce(changed);
      await notify(received, changed);
      await db
        .update(schema.webhookEvent)
        .set({
          attempts: sql`${schema.webhookEvent.attempts} + 1`,
          error: err instanceof Error ? err.message : String(err),
        })
        .where(eq(schema.webhookEvent.id, event.id));
      throw err;
    }
  };
}
