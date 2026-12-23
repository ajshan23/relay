import { type Publisher, publishInboxEvent } from "@relay/core";
import { type createDb, eq, schema, sql } from "@relay/db";
import type { Job, Queue } from "bullmq";
import { createIngest, type InboundHook, type IngestResult } from "./ingest";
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
  afterInbound,
}: {
  db: Db;
  mediaQueue: Queue<MediaJob>;
  redis: Publisher;
  onInbound?: InboundHook;
  afterInbound?: () => void;
}) {
  const { ingest } = createIngest(db, channels(), { onInbound, afterInbound });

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

  return async function processWebhook(job: Job<WebhookJob>) {
    const [event] = await db
      .select()
      .from(schema.webhookEvent)
      .where(eq(schema.webhookEvent.id, job.data.eventId))
      .limit(1);
    if (!event) return;
    const changed: IngestResult["changed"] = [];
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
      const result = await ingest(channels().parse(event.provider, payload), changed);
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
      await db
        .update(schema.webhookEvent)
        .set({
          processedAt: new Date(),
          attempts: sql`${schema.webhookEvent.attempts} + 1`,
          error: null,
          unrouted: result.unrouted > 0,
        })
        .where(eq(schema.webhookEvent.id, event.id));
      await announce(changed);
    } catch (err) {
      // What was saved before the failure is shown now: the retry finds it stored and says nothing.
      await announce(changed);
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
