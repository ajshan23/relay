import { createHash } from "node:crypto";
import {
  isSnsMessage,
  isSnsSubscribeUrl,
  LOCAL_MAIL_BUCKET,
  normalizeEmail,
  type SesReceivedPayload,
  verifySnsMessage,
} from "@relay/channels";
import { fileStorage, newId } from "@relay/core";
import { schema } from "@relay/db";
import { Hono } from "hono";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { webhookJobOptions } from "./meta";

/*
 * Amazon SES news for the email channel, delivered by Amazon SNS: received emails (a receipt rule saves
 * the email to S3 and notifies a topic) and delivery events (a configuration set's event destination).
 * Like the Meta webhook it only checks, stores and queues; the worker reads the email from S3.
 * Mounted at /webhooks/ses, outside /api, because SNS calls the API directly.
 */
export function sesWebhookRoutes(ctx: AppContext) {
  const app = new Hono();
  const topics = (ctx.config.SES_SNS_TOPIC_ARNS ?? "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  app.post("/", async (c) => {
    let body: unknown;
    try {
      // SNS sends JSON with a text/plain content type.
      body = JSON.parse(await c.req.text());
    } catch {
      return c.text("Body is not JSON", 400);
    }
    if (!isSnsMessage(body)) return c.text("Not an SNS message", 400);
    if (topics.length && !topics.includes(body.TopicArn)) return c.text("Unknown topic", 403);
    let valid: boolean;
    try {
      valid = await verifySnsMessage(body);
    } catch (err) {
      // The certificate couldn't be fetched: SNS retries later.
      console.error("[ses webhook] certificate", err);
      return c.text("Try again", 503);
    }
    if (!valid) return c.text("Invalid signature", 401);

    if (body.Type === "SubscriptionConfirmation") {
      // Saving the HTTPS subscription in SNS: confirming it is how SNS learns we want the messages.
      if (body.SubscribeURL && isSnsSubscribeUrl(body.SubscribeURL)) {
        const res = await fetch(body.SubscribeURL, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
        console.log(`[ses webhook] subscription to ${body.TopicArn}: ${res?.ok ? "confirmed" : "failed"}`);
        if (!res?.ok) return c.text("Could not confirm", 502);
      }
      return c.text("OK", 200);
    }
    if (body.Type !== "Notification") return c.text("OK", 200);

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body.Message) as Record<string, unknown>;
    } catch {
      return c.text("OK", 200); // A test message typed in the SNS console.
    }
    await store(ctx, payload, body.MessageId);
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
        action: { type: "S3", bucketName: LOCAL_MAIL_BUCKET, objectKey: key },
      },
    };
    const eventId = await store(ctx, payload as unknown as Record<string, unknown>, id);
    return c.json({ ok: true, eventId }, 201);
  });

  return app;
}

async function store(ctx: AppContext, payload: Record<string, unknown>, snsMessageId: string) {
  const object =
    payload.notificationType === "Received"
      ? "received"
      : typeof payload.eventType === "string"
        ? `event:${payload.eventType}`
        : String(payload.notificationType ?? "other");
  const id = newId("webhookEvent");
  // SNS can deliver the same message twice: its id makes the second one a no-op.
  const dedupeKey = createHash("sha256").update(snsMessageId).digest("hex");
  const inserted = await ctx.db
    .insert(schema.webhookEvent)
    .values({ id, provider: "ses", object, dedupeKey, payload })
    .onConflictDoNothing()
    .returning({ id: schema.webhookEvent.id });
  if (inserted.length)
    await enqueue(ctx.queues.webhooks, "ses", { eventId: id }, { jobId: id, ...webhookJobOptions });
  return inserted[0]?.id ?? null;
}
