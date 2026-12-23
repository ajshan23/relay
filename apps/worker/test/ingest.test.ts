import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * Receiving and sending when many things happen at once, on the local drill database: overlapping
 * webhooks keep their own live updates, receipts in any order end on the furthest one, a retried
 * webhook loses nothing, and one message is never sent twice. Meta is a small fake server.
 */

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = URL;
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";
process.env.CHANNEL_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
process.env.META_GRAPH_URL = "http://127.0.0.1:3998";

const { encryptSecret, newId, queues } = await import("@relay/core");
const { createDb, eq, schema, sql } = await import("@relay/db");
const { whatsappPerSecond } = await import("@relay/channels");
const { Queue, Worker } = await import("bullmq");
const { Redis } = await import("ioredis");
const { createWebhookProcessor } = await import("../src/channels/webhooks");
const { createOutboxProcessor } = await import("../src/channels/outbox");
const { perSecondFor, takeSend } = await import("../src/channels/rate");

const { db, sql: pg } = createDb(URL);
const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
const T = Date.now().toString(36);
const org = `org_in${T}`;
const branch = `br_in${T}`;
const channel = `ch_in${T}`;
const phoneId = `pn${T}`;

const published: { type: string; conversationId?: string }[] = [];
const mediaJobs: string[] = [];
const publisher = {
  publish: async (_: string, raw: string) => {
    published.push(JSON.parse(raw));
    return 1;
  },
};
const mediaQueue = { add: async (_: string, d: { attachmentId: string }) => mediaJobs.push(d.attachmentId) };
const process_ = createWebhookProcessor({ db, mediaQueue: mediaQueue as never, redis: publisher });

let seq = 0;
/** Stores a webhook the way the API does, and returns its id. */
async function webhook(value: Record<string, unknown>) {
  const id = newId("webhookEvent");
  await db.insert(schema.webhookEvent).values({
    id,
    provider: "meta",
    object: "whatsapp_business_account",
    dedupeKey: `${T}-${++seq}`,
    payload: {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { phone_number_id: phoneId, display_phone_number: "1" },
                ...value,
              },
            },
          ],
        },
      ],
    },
  });
  return id;
}
const run = (eventId: string) => process_({ data: { eventId } } as never);
const seconds = (ago = 0) => String(Math.floor(Date.now() / 1000) - ago);
const text = (from: string, id: string, body = "hi", ago = 0) => ({
  contacts: [{ wa_id: from, profile: { name: "Asha" } }],
  messages: [{ from, id, timestamp: seconds(ago), type: "text", text: { body } }],
});
const tick = (id: string, status: string) => ({
  statuses: [{ id, status, timestamp: seconds(), recipient_id: "91" }],
});

async function newChat() {
  const phone = `91777${String(++seq).padStart(7, "0")}`;
  await run(await webhook(text(phone, `wamid.first_${T}_${seq}`)));
  const [row] = await db
    .select({ id: schema.conversation.id })
    .from(schema.conversation)
    .innerJoin(schema.contactIdentity, eq(schema.contactIdentity.id, schema.conversation.contactIdentityId))
    .where(eq(schema.contactIdentity.externalId, phone));
  assert.ok(row);
  return { id: row.id, phone };
}

async function outgoing(conversationId: string, over: Record<string, unknown> = {}) {
  const id = newId("message");
  await db.insert(schema.message).values({
    id,
    organizationId: org,
    conversationId,
    channelAccountId: channel,
    direction: "outbound",
    senderType: "user",
    type: "text",
    content: { type: "text", text: "hello" },
    status: "queued",
    sentAt: new Date(),
    ...over,
  } as never);
  return id;
}
const messageRow = async (id: string) =>
  (await db.select().from(schema.message).where(eq(schema.message.id, id)))[0];

let graph: Server;
let sends = 0;

before(async () => {
  graph = createServer((req, res) => {
    req.resume();
    req.on("end", () =>
      setTimeout(() => {
        sends++;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ messages: [{ id: `wamid.sent_${T}_${sends}` }] }));
      }, 40),
    );
  }).listen(3998, "127.0.0.1");
  await db.insert(schema.organization).values({ id: org, name: "Lumen", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: phoneId,
    displayName: "Lumen",
    credentials: encryptSecret({ accessToken: "t" }, process.env.CHANNEL_SECRET_KEY ?? ""),
    branchId: branch,
  });
});
beforeEach(() => {
  published.length = 0;
  mediaJobs.length = 0;
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.execute(sql`delete from webhook_event where dedupe_key like ${`${T}-%`}`);
  graph.close();
  redis.disconnect();
  await pg.end();
});

describe("receiving", () => {
  it("keeps every live update when webhooks overlap", async () => {
    // A customer's message takes many steps; a receipt for an unknown message takes one.
    let heard = 0;
    for (let i = 0; i < 60; i++) {
      published.length = 0;
      const a = await webhook(text(`91888${String(i).padStart(7, "0")}`, `wamid.o_${T}_${i}`));
      const b = await webhook(tick(`wamid.unknown_${T}_${i}`, "delivered"));
      await Promise.all([run(a), run(b)]);
      heard += published.length;
    }
    assert.equal(heard, 60);
  });

  it("ends on the furthest receipt, in any order and all at once", async () => {
    const chat = await newChat();
    const orders = [
      ["sent", "delivered", "read"],
      ["read", "delivered", "sent"],
      ["delivered", "read", "sent"],
    ];
    const ids: string[] = [];
    for (let i = 0; i < 45; i++) {
      const externalId = `wamid.r_${T}_${i}`;
      ids.push(await outgoing(chat.id, { status: "accepted", externalId }));
      const hooks = [];
      for (const s of orders[i % 3] ?? []) hooks.push(await webhook(tick(externalId, s)));
      await Promise.all(hooks.map(run));
    }
    for (const id of ids) {
      const row = await messageRow(id);
      assert.equal(row?.status, "read");
      assert.ok(row?.readAt && row.deliveredAt);
    }
  });

  it("treats failed as final, unless the message arrived after all", async () => {
    const chat = await newChat();
    const id = await outgoing(chat.id, { status: "accepted", externalId: `wamid.f_${T}` });
    await run(await webhook(tick(`wamid.f_${T}`, "failed")));
    await run(await webhook(tick(`wamid.f_${T}`, "sent")));
    assert.equal((await messageRow(id))?.status, "failed");
    await run(await webhook(tick(`wamid.f_${T}`, "delivered")));
    assert.equal((await messageRow(id))?.status, "delivered");
    await run(await webhook(tick(`wamid.f_${T}`, "failed")));
    assert.equal((await messageRow(id))?.status, "delivered");
  });

  it("keeps the newest message as the chat's preview when an older one comes late", async () => {
    const chat = await newChat();
    await run(await webhook(text(chat.phone, `wamid.new_${T}`, "newest")));
    await run(await webhook(text(chat.phone, `wamid.old_${T}`, "older", 600)));
    const [c] = await db.select().from(schema.conversation).where(eq(schema.conversation.id, chat.id));
    assert.equal(c?.lastMessagePreview?.text, "newest");
    assert.equal(typeof c?.lastMessagePreview, "object");
  });

  it("queues a photo's download again when the first try stopped after saving it", async () => {
    const value = {
      contacts: [{ wa_id: "917770001", profile: { name: "Asha" } }],
      messages: [
        {
          from: "917770001",
          id: `wamid.photo_${T}`,
          timestamp: seconds(),
          type: "image",
          image: { id: "media1", mime_type: "image/jpeg", sha256: "x" },
        },
      ],
    };
    const event = await webhook(value);
    const down = createWebhookProcessor({
      db,
      mediaQueue: { add: async () => Promise.reject(new Error("redis is away")) } as never,
      redis: publisher,
    });
    await assert.rejects(down({ data: { eventId: event } } as never), /redis is away/);
    assert.equal(published.length, 1, "the message shows even though the job failed");
    await run(event);
    assert.equal(mediaJobs.length, 1);
    await run(event);
    const rows = await db
      .select()
      .from(schema.message)
      .where(eq(schema.message.externalId, `wamid.photo_${T}`));
    assert.equal(rows.length, 1);
  });
});

describe("sending", () => {
  it("sends once when two jobs for one message run together", async () => {
    const chat = await newChat();
    const send = createOutboxProcessor({ db, redis });
    const id = await outgoing(chat.id);
    const before = sends;
    const job = { data: { messageId: id }, attemptsMade: 0, opts: { attempts: 6 } };
    await Promise.allSettled([send(job as never), send(job as never), send(job as never)]);
    assert.equal(sends - before, 1);
    assert.equal((await messageRow(id))?.status, "accepted");
  });

  it("sends a reply at once in the middle of a big broadcast", async () => {
    const chat = await newChat();
    const broadcastId = `bc_in${T}`;
    await db.insert(schema.broadcast).values({
      id: broadcastId,
      organizationId: org,
      branchId: branch,
      name: "Sale",
      channelType: "whatsapp",
      channelAccountId: channel,
      content: { kind: "template" } as never,
      audience: {} as never,
      schedule: {} as never,
      status: "sending",
    });
    await db.execute(sql`
      insert into message (id, organization_id, conversation_id, channel_account_id, direction, sender_type, type, content, status, sent_at, broadcast_id)
      select ${`msg_bulk${T}_`} || g, ${org}, ${chat.id}, ${channel}, 'outbound', 'system', 'template',
        '{"type":"template","name":"sale","language":"en","values":{}}'::jsonb, 'queued', now(), ${broadcastId}
      from generate_series(1, 400) g`);
    const send = createOutboxProcessor({ db, redis });
    const prefix = `t${T}`;
    const lanes = [queues.outbox, queues.outboxBulk].map((name) => ({
      queue: new Queue(name, { connection: redis, prefix }),
      worker: new Worker(name, send, { connection: redis, prefix, concurrency: 20 }),
    }));
    const [live, bulk] = lanes;
    assert.ok(live && bulk);
    await bulk.queue.addBulk(
      Array.from({ length: 400 }, (_, i) => {
        const id = `msg_bulk${T}_${i + 1}`;
        return { name: "send", data: { messageId: id }, opts: { jobId: id } };
      }),
    );
    // The number is at full broadcast speed by now, with seconds of messages still waiting.
    await new Promise((r) => setTimeout(r, 1500));
    const id = await outgoing(chat.id);
    const started = Date.now();
    await live.queue.add("send", { messageId: id }, { jobId: id });
    while ((await messageRow(id))?.status !== "accepted" && Date.now() - started < 5000)
      await new Promise((r) => setTimeout(r, 20));
    const took = Date.now() - started;
    const [{ n } = { n: 0 }] = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from message where broadcast_id = ${broadcastId} and status = 'queued'`,
    );
    for (const l of lanes) {
      await l.worker.close(true);
      await l.queue.obliterate({ force: true });
      await l.queue.close();
    }
    assert.ok(n > 100, `the broadcast was still going (${n} waiting)`);
    assert.ok(took < 1000, `the reply took ${took} ms`);
  });

  it("knows each number's speed", () => {
    assert.equal(whatsappPerSecond({}), 70);
    assert.equal(whatsappPerSecond({ throughput: "HIGH" }), 900);
    assert.equal(whatsappPerSecond({ onboarding: { coexistence: true }, throughput: "HIGH" }), 18);
    // The number left the phone app since it was connected: Meta's word wins.
    assert.equal(whatsappPerSecond({ onboarding: { coexistence: true }, onBizApp: false }), 70);
  });

  it("keeps room for replies however many broadcast messages wait", async () => {
    const account = { type: "whatsapp" as const, providerMeta: { onboarding: { coexistence: true } } };
    // Start early in a second, so the whole test falls inside it.
    await new Promise((r) => setTimeout(r, 1010 - (Date.now() % 1000)));
    const key = `test_${T}`;
    const bulk = await Promise.all(
      Array.from({ length: 200 }, () => takeSend(redis, key, perSecondFor(account, true))),
    );
    assert.equal(bulk.filter((w) => w === 0).length, 15);
    assert.ok(bulk.every((w) => w <= 1500));
    const replies = await Promise.all(
      Array.from({ length: 10 }, () => takeSend(redis, key, perSecondFor(account))),
    );
    assert.equal(replies.filter((w) => w === 0).length, 3);
  });
});
