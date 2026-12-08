import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

/*
 * The SQS copy of SES news (channels/ses-queue.ts) on the local drill database: a message is stored
 * once however many copies arrive (the webhook's included), leaves the queue only once stored, and
 * anything that isn't a genuine SNS message from our topics is dropped without being stored.
 */

process.env.DATABASE_URL ??= "postgres://relay:relay@localhost:5544/relay_drill";
process.env.REDIS_URL ??= "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";

const { sesWebhookRecord } = await import("@relay/channels");
const { createDb, inArray, schema } = await import("@relay/db");
const { createSesQueueReader } = await import("../src/channels/ses-queue");

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(URL);
const T = Date.now().toString(36);
const TOPIC = "arn:aws:sns:ap-south-1:111122223333:relay-ses-inbound";
const keys: string[] = [];

const ses = (n: number) => ({
  notificationType: "Received",
  mail: {
    messageId: `ses-${T}-${n}`,
    timestamp: new Date().toISOString(),
    source: "a@x.test",
    destination: [],
  },
  receipt: {
    recipients: ["lumen@in.operium.test"],
    action: { type: "S3", bucketName: "b", objectKey: `k${n}` },
  },
});

/** An SNS envelope as the queue holds it (raw message delivery off). */
function envelope(n: number, over: Record<string, unknown> = {}) {
  const messageId = `sns-${T}-${n}`;
  keys.push(sesWebhookRecord(ses(n), messageId).dedupeKey);
  return JSON.stringify({
    Type: "Notification",
    MessageId: messageId,
    TopicArn: TOPIC,
    Message: JSON.stringify(ses(n)),
    Timestamp: new Date().toISOString(),
    SignatureVersion: "1",
    Signature: "c2lnbmVk",
    SigningCertURL: "https://sns.ap-south-1.amazonaws.com/cert.pem",
    ...over,
  });
}

/** A queue of given bodies; remembers what was removed. */
function fakeSqs(bodies: string[]) {
  const removed: string[] = [];
  return {
    removed,
    sqs: {
      receive: async () => bodies.splice(0).map((body, i) => ({ body, receipt: `r${i}:${body.length}` })),
      remove: async (receipt: string) => {
        removed.push(receipt);
      },
    },
  };
}

function fakeJobs(fail = false) {
  const added: string[] = [];
  return {
    added,
    queue: {
      add: async (_name: string, data: { eventId: string }) => {
        if (fail) throw new Error("redis away");
        added.push(data.eventId);
      },
    } as never,
  };
}

const genuine = async () => true;

async function stored(n: number) {
  return db
    .select()
    .from(schema.webhookEvent)
    .where(inArray(schema.webhookEvent.dedupeKey, [sesWebhookRecord(ses(n), `sns-${T}-${n}`).dedupeKey]));
}

after(async () => {
  if (keys.length) await db.delete(schema.webhookEvent).where(inArray(schema.webhookEvent.dedupeKey, keys));
  await pg.end();
});

describe("SES news from the SQS queue", () => {
  it("stores a notification once, queues it, and removes every copy from the queue", async () => {
    const body = envelope(1);
    const q = fakeSqs([body, body]);
    const jobs = fakeJobs();
    const reader = createSesQueueReader({
      db,
      sqs: q.sqs,
      webhooks: jobs.queue,
      topics: [TOPIC],
      verify: genuine,
    });
    const outcomes = await reader.poll(new AbortController().signal);
    assert.deepEqual(outcomes, ["stored", "duplicate"]);
    assert.equal(q.removed.length, 2);
    const rows = await stored(1);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.provider, "ses");
    assert.equal(rows[0]?.object, "received");
    assert.deepEqual(jobs.added, [rows[0]?.id]);
  });

  it("is a no-op when the webhook already stored the same SNS message", async () => {
    const body = envelope(2);
    const { object, dedupeKey } = sesWebhookRecord(ses(2), `sns-${T}-2`);
    await db
      .insert(schema.webhookEvent)
      .values({ id: `whe_hook_${T}`, provider: "ses", object, dedupeKey, payload: ses(2) });
    const q = fakeSqs([body]);
    const jobs = fakeJobs();
    const reader = createSesQueueReader({
      db,
      sqs: q.sqs,
      webhooks: jobs.queue,
      topics: [TOPIC],
      verify: genuine,
    });
    assert.deepEqual(await reader.poll(new AbortController().signal), ["duplicate"]);
    assert.equal(q.removed.length, 1);
    assert.equal(jobs.added.length, 0);
    assert.equal((await stored(2)).length, 1);
  });

  it("drops a bad signature, an unknown topic and a body that isn't JSON without storing them", async () => {
    const q = fakeSqs([
      envelope(3),
      envelope(4, { TopicArn: "arn:aws:sns:ap-south-1:999:other" }),
      "not json",
    ]);
    const reader = createSesQueueReader({
      db,
      sqs: q.sqs,
      webhooks: fakeJobs().queue,
      topics: [TOPIC],
      verify: async (m) => m.MessageId !== `sns-${T}-3`,
    });
    assert.deepEqual(await reader.poll(new AbortController().signal), ["skipped", "skipped", "skipped"]);
    assert.equal(q.removed.length, 3, "they would never get better: off the queue");
    assert.equal((await stored(3)).length, 0);
    assert.equal((await stored(4)).length, 0);
  });

  it("leaves a message on the queue when it can't be checked or stored yet", async () => {
    const q = fakeSqs([envelope(5)]);
    const reader = createSesQueueReader({
      db,
      sqs: q.sqs,
      webhooks: fakeJobs().queue,
      topics: [TOPIC],
      verify: async () => {
        throw new Error("SNS certificate fetch failed (503)");
      },
    });
    assert.deepEqual(await reader.poll(new AbortController().signal), []);
    assert.equal(q.removed.length, 0, "SQS shows it again later");
    assert.equal((await stored(5)).length, 0);
  });

  it("still stores and removes the message when Redis is away (the requeue sweep queues it)", async () => {
    const q = fakeSqs([envelope(6)]);
    const reader = createSesQueueReader({
      db,
      sqs: q.sqs,
      webhooks: fakeJobs(true).queue,
      topics: [TOPIC],
      verify: genuine,
    });
    assert.deepEqual(await reader.poll(new AbortController().signal), ["stored"]);
    assert.equal(q.removed.length, 1);
    const rows = await stored(6);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.processedAt, null);
  });
});
