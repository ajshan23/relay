import { DeleteMessageCommand, ReceiveMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import {
  awsClientConfig,
  checkSnsMessage,
  type SesConfig,
  type SnsMessage,
  sesWebhookRecord,
} from "@relay/channels";
import { newId } from "@relay/core";
import { type createDb, schema } from "@relay/db";
import { reportError } from "@relay/errors";
import type { Queue } from "bullmq";
import { webhookJobOptions } from "../maintenance/requeue";
import type { WebhookJob } from "./webhooks";

type Db = ReturnType<typeof createDb>["db"];

/*
 * The second way SES news reaches Relay. SNS sends every notification (received emails, delivery events)
 * to the API over HTTPS, but gives up after about a minute when the API doesn't answer, and the email
 * would never show up. The same topics also feed an SQS queue that keeps each message for days; this
 * reader takes them from there and stores them exactly like the webhook does. Both copies carry SNS's
 * message id, which is the webhook_event dedupe key, so the second copy to arrive is a no-op.
 *
 * A message leaves the queue only once Postgres has it. If storing fails, SQS shows it again after the
 * visibility timeout; after several failures it moves to the queue's dead-letter queue (set up in AWS).
 */

export type SqsMessage = { body: string; receipt: string };

/** The few SQS calls the reader needs, so tests can stand in for AWS. */
export type SqsLike = {
  receive(signal: AbortSignal): Promise<SqsMessage[]>;
  remove(receipt: string): Promise<void>;
};

export type QueueOutcome = "stored" | "duplicate" | "skipped";

export function createSqs(config: SesConfig, queueUrl: string): SqsLike {
  const client = new SQSClient({ ...awsClientConfig(config), maxAttempts: 3 });
  return {
    async receive(signal) {
      const res = await client.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: 10,
          // Long polling: one call waits up to 20 s for mail, which keeps it cheap and still instant.
          WaitTimeSeconds: 20,
          VisibilityTimeout: 120,
        }),
        { abortSignal: signal },
      );
      return (res.Messages ?? []).flatMap((m) =>
        m.Body && m.ReceiptHandle ? [{ body: m.Body, receipt: m.ReceiptHandle }] : [],
      );
    },
    async remove(receipt) {
      await client.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: receipt }));
    },
  };
}

export function createSesQueueReader({
  db,
  sqs,
  webhooks,
  topics,
  verify,
}: {
  db: Db;
  sqs: SqsLike;
  webhooks: Queue<WebhookJob>;
  topics: string[];
  verify?: (m: SnsMessage) => Promise<boolean>;
}) {
  /**
   * Stores one queued SNS message. Returns what happened; throws when it should stay on the queue and
   * come back later (the database is away, or SNS's certificate couldn't be fetched).
   */
  async function handle(body: string): Promise<QueueOutcome> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      console.warn("[ses queue] a message that isn't JSON was dropped");
      return "skipped";
    }
    const check = await checkSnsMessage(parsed, topics, verify);
    if (!check.ok) {
      console.warn(`[ses queue] dropped: ${check.reason}`);
      return "skipped";
    }
    if (check.message.Type !== "Notification" || !check.payload) return "skipped";
    const { object, dedupeKey } = sesWebhookRecord(check.payload, check.message.MessageId);
    const id = newId("webhookEvent");
    const inserted = await db
      .insert(schema.webhookEvent)
      .values({ id, provider: "ses", object, dedupeKey, payload: check.payload })
      .onConflictDoNothing()
      .returning({ id: schema.webhookEvent.id });
    if (!inserted.length) return "duplicate";
    // The row is the truth: if Redis is away, the requeue sweep picks the event up within a minute.
    await webhooks
      .add("ses", { eventId: id }, { jobId: id, ...webhookJobOptions })
      .catch((err: Error) => console.warn(`[ses queue] ${id} stored, not queued yet: ${err.message}`));
    console.log(`[ses queue] stored ${object} ${id} (the webhook had missed it)`);
    return "stored";
  }

  /** One receive: stores what came and removes each stored (or unusable) message from the queue. */
  async function poll(signal: AbortSignal) {
    const messages = await sqs.receive(signal);
    const outcomes: QueueOutcome[] = [];
    for (const m of messages) {
      try {
        outcomes.push(await handle(m.body));
      } catch (err) {
        // Left on the queue: SQS shows it again after the visibility timeout.
        reportError(err, { area: "email receiving", group: "not stored, stays queued" });
        continue;
      }
      await sqs.remove(m.receipt);
    }
    return outcomes;
  }

  /** Reads until stopped; the returned function stops it (and waits for the current receive). */
  function start() {
    const abort = new AbortController();
    let failures = 0;
    const loop = (async () => {
      console.log("ses queue reader ready");
      while (!abort.signal.aborted) {
        try {
          await poll(abort.signal);
          failures = 0;
        } catch (err) {
          if (abort.signal.aborted) break;
          failures++;
          // AWS away or keys wrong: say so, then wait a little longer each time (up to a minute).
          // Once is a hiccup; the third time in a row somebody should look.
          if (failures === 3) reportError(err, { area: "email receiving", group: "queue not readable" });
          else console.warn(`[ses queue] receive failed (${failures})`, (err as Error).message);
          await new Promise((r) => setTimeout(r, Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5))));
        }
      }
    })();
    return async () => {
      abort.abort();
      await loop;
    };
  }

  return { handle, poll, start };
}
