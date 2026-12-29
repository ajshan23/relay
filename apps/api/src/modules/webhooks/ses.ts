import {
  checkSnsMessage,
  isSnsSubscribeUrl,
  LOCAL_MAIL_BUCKET,
  normalizeEmail,
  type SesReceivedPayload,
  sesWebhookRecord,
  snsTopics,
} from "@relay/channels";
import { fileStorage, newId } from "@relay/core";
import { schema } from "@relay/db";
import { reportError } from "@relay/errors";
import { Hono } from "hono";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { webhookJobOptions } from "./meta";

/*
 * Amazon SES news for the email channel, delivered by Amazon SNS: received emails (a receipt rule saves
 * the email to S3 and notifies a topic) and delivery events (a configuration set's event destination).
 * Like the Meta webhook it only checks, stores and queues; the worker reads the email from S3.
 * Mounted at /webhooks/ses, outside /api, because SNS calls the API directly. The worker reads the same
 * messages from an SQS queue as well (channels/ses-queue.ts), for when this endpoint was down.
 */
export function sesWebhookRoutes(ctx: AppContext) {
  const app = new Hono();
  const topics = snsTopics(ctx.config.SES_SNS_TOPIC_ARNS);

  app.post("/", async (c) => {
    // Without a topic allow-list, any correctly-signed SNS message is accepted — including from an
    // attacker's own topic, which could inject email into any inbox. Refuse rather than trust the world.
    if (!topics.length && ctx.config.NODE_ENV === "production")
      return c.text("SES webhook is not configured (set SES_SNS_TOPIC_ARNS).", 503);
    let body: unknown;
    try {
      // SNS sends JSON with a text/plain content type.
      body = JSON.parse(await c.req.text());
    } catch {
      return c.text("Body is not JSON", 400);
    }
    let check: Awaited<ReturnType<typeof checkSnsMessage>>;
    try {
      check = await checkSnsMessage(body, topics);
    } catch (err) {
      // The certificate couldn't be fetched: SNS retries later.
      reportError(err, { area: "email receiving", level: "warning", group: "certificate" });
      return c.text("Try again", 503);
    }
    if (!check.ok) return c.text(check.reason, check.status);
    const message = check.message;

    if (message.Type === "SubscriptionConfirmation") {
      // Saving the HTTPS subscription in SNS: confirming it is how SNS learns we want the messages.
      if (message.SubscribeURL && isSnsSubscribeUrl(message.SubscribeURL)) {
        const res = await fetch(message.SubscribeURL, { signal: AbortSignal.timeout(10_000) }).catch(
          () => null,
        );
        console.log(`[ses webhook] subscription to ${message.TopicArn}: ${res?.ok ? "confirmed" : "failed"}`);
        if (!res?.ok) return c.text("Could not confirm", 502);
      }
      return c.text("OK", 200);
    }
    // Other types, and a test message typed in the SNS console (not JSON), have nothing to store.
    if (message.Type !== "Notification" || !check.payload) return c.text("OK", 200);
    await store(ctx, check.payload, message.MessageId);
    return c.text("OK", 200);
  });

  /*
   * Development only: hand Relay an email as if SES had received it. Body: { to, eml } where eml is the
   * raw email (what "Show original" / "Download message" gives in Gmail). Goes through the same worker
   * path as a real email, files included.
   */
  app.post("/dev", async (c) => {
    if (ctx.config.NODE_ENV === "production") return c.text("Not found", 404);
    const input = (await c.req.json().catch(() => null)) as { to?: string; eml?: string } | null;
    const to = normalizeEmail(input?.to);
    if (!to || !input?.eml) return c.json({ error: "Send { to, eml }" }, 400);
    const id = newId("webhookEvent");
    const key = `inbound-mail/dev/${id}.eml`;
    await fileStorage().put(key, new TextEncoder().encode(input.eml), { contentType: "message/rfc822" });
    const payload: SesReceivedPayload = {
      notificationType: "Received",
      mail: { messageId: id, timestamp: new Date().toISOString(), source: "dev", destination: [to] },
      receipt: {
        recipients: [to],
        spamVerdict: { status: "PASS" },
        virusVerdict: { status: "PASS" },
        dmarcVerdict: { status: "PASS" },
        action: { type: "S3", bucketName: LOCAL_MAIL_BUCKET, objectKey: key },
      },
    };
    const eventId = await store(ctx, payload as unknown as Record<string, unknown>, id);
    return c.json({ ok: true, eventId }, 201);
  });

  return app;
}

async function store(ctx: AppContext, payload: Record<string, unknown>, snsMessageId: string) {
  // The worker must download and parse the email from S3 itself; a notification never carries a
  // ready-made `parsed` body (that's Relay's own enrichment), so drop it and never let one be injected.
  if ("parsed" in payload) delete (payload as { parsed?: unknown }).parsed;
  const { object, dedupeKey } = sesWebhookRecord(payload, snsMessageId);
  const id = newId("webhookEvent");
  // SNS can deliver the same message twice (and the worker's SQS copy too): its id makes the rest no-ops.
  const inserted = await ctx.db
    .insert(schema.webhookEvent)
    .values({ id, provider: "ses", object, dedupeKey, payload })
    .onConflictDoNothing()
    .returning({ id: schema.webhookEvent.id });
  if (inserted.length)
    await enqueue(ctx.queues.webhooks, "ses", { eventId: id }, { jobId: id, ...webhookJobOptions });
  return inserted[0]?.id ?? null;
}
