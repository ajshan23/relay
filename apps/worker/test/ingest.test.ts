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
async function webhook(value: Record<string, unknown>, field = "messages") {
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
              field,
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
/** This message's next send is refused with a Meta error code. */
let refuse: { id: string; code: number } | null = null;

before(async () => {
  graph = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () =>
      setTimeout(() => {
        res.setHeader("content-type", "application/json");
        if (refuse && body.includes(refuse.id)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: "refused", code: refuse.code } }));
          refuse = null;
          return;
        }
        sends++;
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
  it("brings old phone-app chats in closed, without counting them as closed today", async () => {
    const phone = `91666${String(++seq).padStart(7, "0")}`;
    const old = (id: string, body: string, ago: number) => ({
      from: phone,
      id: `wamid.${id}_${T}`,
      timestamp: seconds(ago),
      type: "text",
      text: { body },
      history_context: { status: "read" },
    });
    await run(
      await webhook(
        {
          history: [
            {
              metadata: { phase: 0, chunk_order: 1, progress: 50 },
              threads: [{ id: phone, messages: [old("h1", "how much is cleaning?", 90_000)] }],
            },
          ],
        },
        "history",
      ),
    );
    const chat = async () => {
      const [row] = await db
        .select({ status: schema.conversation.status, closedAt: schema.conversation.closedAt })
        .from(schema.conversation)
        .innerJoin(
          schema.contactIdentity,
          eq(schema.contactIdentity.id, schema.conversation.contactIdentityId),
        )
        .where(eq(schema.contactIdentity.externalId, phone));
      return row;
    };
    assert.deepEqual(await chat(), { status: "closed", closedAt: null });
    // Writing in now opens it like any other.
    await run(await webhook(text(phone, `wamid.h2_${T}`)));
    assert.equal((await chat())?.status, "open");
  });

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

describe("customers we know", () => {
  const value = (from: string, message: Record<string, unknown>) => ({
    contacts: [{ wa_id: from, profile: { name: "Asha" } }],
    messages: [{ from, timestamp: seconds(), ...message }],
  });
  const stored = async (externalId: string) =>
    (await db.select().from(schema.message).where(eq(schema.message.externalId, externalId)))[0];

  it("saves an answer to our message, a photo and a reaction like before", async () => {
    const chat = await newChat();
    await db
      .update(schema.conversation)
      .set({ status: "closed", snoozedUntil: new Date(Date.now() + 86_400_000), windowExpiresAt: null })
      .where(eq(schema.conversation.id, chat.id));
    const ours = await outgoing(chat.id, { status: "sent", externalId: `wamid.ours_${T}` });
    await run(
      await webhook(
        value(chat.phone, {
          id: `wamid.answer_${T}`,
          type: "text",
          text: { body: 'It\'s "fine" 👍' },
          context: { from: "1", id: `wamid.ours_${T}` },
        }),
      ),
    );
    const answer = await stored(`wamid.answer_${T}`);
    assert.equal(answer?.replyToMessageId, ours);
    assert.equal(answer?.content.text, 'It\'s "fine" 👍');
    assert.equal(answer?.direction, "inbound");
    assert.ok(answer?.senderIdentityId);
    const [c] = await db.select().from(schema.conversation).where(eq(schema.conversation.id, chat.id));
    assert.equal(c?.status, "open");
    assert.equal(c?.snoozedUntil, null);
    // The reply window: 24 hours from their message.
    assert.ok(Math.abs((c?.windowExpiresAt?.getTime() ?? 0) - Date.now() - 86_400_000) < 10_000);
    assert.ok(Math.abs((c?.lastInboundAt?.getTime() ?? 0) - Date.now()) < 10_000);

    mediaJobs.length = 0;
    await run(
      await webhook(
        value(chat.phone, {
          id: `wamid.pic_${T}`,
          type: "image",
          image: { id: "media9", mime_type: "image/jpeg", sha256: "abc", caption: "Look" },
        }),
      ),
    );
    const [file] = await db
      .select()
      .from(schema.attachment)
      .where(eq(schema.attachment.messageId, (await stored(`wamid.pic_${T}`))?.id ?? ""));
    assert.equal(file?.providerMediaId, "media9");
    assert.equal(file?.kind, "image");
    assert.equal(file?.mimeType, "image/jpeg");
    assert.deepEqual(mediaJobs, [file?.id]);

    await run(
      await webhook(
        value(chat.phone, {
          id: `wamid.heart_${T}`,
          type: "reaction",
          reaction: { message_id: `wamid.ours_${T}`, emoji: "❤️" },
        }),
      ),
    );
    assert.equal((await stored(`wamid.heart_${T}`))?.content.targetMessageId, ours);
  });

  it("marks what they sent on from another chat, known customer or new", async () => {
    const chat = await newChat();
    const text = { type: "text", text: { body: "Look at this" } };
    const context = { forwarded: true };
    await run(await webhook(value(chat.phone, { id: `wamid.fwd_${T}`, ...text, context })));
    await run(await webhook(value(chat.phone, { id: `wamid.own_${T}`, ...text })));
    await run(
      await webhook(value(`9715${T.replace(/\D/g, "0")}77`, { id: `wamid.fwdnew_${T}`, ...text, context })),
    );
    assert.equal((await stored(`wamid.fwd_${T}`))?.forwarded, true);
    assert.equal((await stored(`wamid.own_${T}`))?.forwarded, false);
    assert.equal((await stored(`wamid.fwdnew_${T}`))?.forwarded, true);
  });

  it("still opts out on STOP and back in on START", async () => {
    const chat = await newChat();
    const optedOut = async () =>
      (
        await db.execute<{ n: number }>(sql`select count(*)::int as n from contact_opt_out o
          join conversation c on c.contact_id = o.contact_id where c.id = ${chat.id}`)
      )[0]?.n;
    await run(await webhook(text(chat.phone, `wamid.stop_${T}`, "STOP")));
    assert.equal(await optedOut(), 1);
    await run(await webhook(text(chat.phone, `wamid.start_${T}`, "start")));
    assert.equal(await optedOut(), 0);
  });

  it("follows a new name, once", async () => {
    const chat = await newChat();
    const renamed = { ...text(chat.phone, `wamid.name_${T}`), contacts: [] as unknown[] };
    renamed.contacts = [{ wa_id: chat.phone, profile: { name: "Asha Rao" } }];
    await run(await webhook(renamed));
    const [row] = await db
      .select()
      .from(schema.contactIdentity)
      .where(eq(schema.contactIdentity.externalId, chat.phone));
    assert.equal(row?.profileName, "Asha Rao");
    assert.ok(await stored(`wamid.name_${T}`));
  });

  it("saves one person's quick messages in the order they came", async () => {
    const chat = await newChat();
    const other = await newChat();
    const ids: string[] = [];
    for (let i = 0; i < 40; i++)
      ids.push(await webhook(text(i % 4 ? chat.phone : other.phone, `wamid.q_${T}_${i}`, `${i}`)));
    await Promise.all(ids.map(run));
    const rows = await db.execute<{ text: string }>(sql`
      select content ->> 'text' as text from message where conversation_id = ${chat.id}
        and external_id like ${`wamid.q_${T}_%`} order by created_at, id`);
    assert.deepEqual(
      rows.map((x) => Number(x.text)),
      Array.from({ length: 40 }, (_, i) => i).filter((i) => i % 4),
    );
  });

  it("saves a webhook full of receipts together, and notes a number that isn't ours", async () => {
    const chat = await newChat();
    const ids: string[] = [];
    for (let i = 0; i < 120; i++)
      ids.push(await outgoing(chat.id, { status: "accepted", externalId: `wamid.many_${T}_${i}` }));
    const statuses = ids.flatMap((_, i) => [
      ...tick(`wamid.many_${T}_${i}`, "read").statuses,
      ...tick(`wamid.many_${T}_${i}`, "delivered").statuses,
    ]);
    published.length = 0;
    await run(await webhook({ statuses }));
    const [{ n } = { n: 0 }] = await db.execute<{ n: number }>(sql`select count(*)::int as n from message
      where external_id like ${`wamid.many_${T}_%`} and status = 'read' and delivered_at is not null and read_at is not null`);
    assert.equal(n, 120);
    assert.equal(published.length, 120);

    const elsewhere = await webhook({ ...tick("x", "read"), metadata: { phone_number_id: "not-ours" } });
    await run(elsewhere);
    const [event] = await db.select().from(schema.webhookEvent).where(eq(schema.webhookEvent.id, elsewhere));
    assert.equal(event?.unrouted, true);
    assert.equal(event?.attempts, 1);
    assert.ok(event?.processedAt);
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

  it("slows the whole number down when Meta says it's too fast, and loses nothing", async () => {
    const chat = await newChat();
    const send = createOutboxProcessor({ db, redis });
    const id = await outgoing(chat.id);
    refuse = { id, code: 130429 };
    const later: number[] = [];
    const job = {
      data: { messageId: id },
      attemptsMade: 5,
      opts: { attempts: 6 },
      timestamp: Date.now(),
      moveToDelayed: async (at: number) => later.push(at - Date.now()),
    };
    await assert.rejects(send(job as never, "token"), { name: "DelayedError" });
    assert.ok((later[0] ?? 0) >= 900 && (later[0] ?? 0) <= 3100);
    assert.equal((await messageRow(id))?.status, "queued", "even its last try isn't used up");
    // Half the speed, for everything from this number.
    await new Promise((r) => setTimeout(r, 1010 - (Date.now() % 1000)));
    const taken = await Promise.all(Array.from({ length: 60 }, () => takeSend(redis, channel, 40)));
    const went = taken.filter((w) => w === 0).length;
    assert.ok(went >= 20 && went <= 22, `${went} went`);
    await redis.del(`rate:slow:${channel}`);
    await new Promise((r) => setTimeout(r, 1010 - (Date.now() % 1000)));
    await send(job as never, "token");
    assert.equal((await messageRow(id))?.status, "accepted");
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
