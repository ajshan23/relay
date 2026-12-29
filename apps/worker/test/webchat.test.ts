import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";

/*
 * Website chat in the worker, on the local drill database: a stored visitor message becomes a contact, a
 * chat and a message like any other; what a visitor types about themselves never joins them to somebody
 * else; and replies, "typing…" and "read" reach that visitor's windows only.
 */

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = URL;
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";
process.env.CHANNEL_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");

const { encryptSecret, newId } = await import("@relay/core");
const { webchatChannel, webchatInboundId } = await import("@relay/core/webchat");
const { createDb, eq, openDirectChat, schema, sql } = await import("@relay/db");
const { Redis } = await import("ioredis");
const { createWebhookProcessor } = await import("../src/channels/webhooks");
const { createOutboxProcessor } = await import("../src/channels/outbox");
const { createSignalProcessor } = await import("../src/channels/signals");
const { connectChannels } = await import("../src/channels/registry");

const { db, sql: pg } = createDb(URL);
const redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
const T = Date.now().toString(36);
const org = `org_ww${T}`;
const branch = `br_ww${T}`;
const channel = `ch_ww${T}`;
const whatsapp = `ch_wa${T}`;
const key = `web_${T}`;

/** What visitors' windows were told. */
const told: { channel: string; type: string }[] = [];
connectChannels({
  publish: async (to: string, raw: string) => {
    told.push({ channel: to, type: (JSON.parse(raw) as { type: string }).type });
    return 1;
  },
});
const heard: { optOut: unknown; reply: unknown; text: string }[] = [];
const work = createWebhookProcessor({
  db,
  mediaQueue: { add: async () => undefined } as never,
  redis: { publish: async () => 0 },
  inboundCall: (event) => {
    heard.push(event as never);
    return sql`null::jsonb`;
  },
});

const newVisitor = () => `v${randomBytes(13).toString("hex")}`;
let seq = 0;
async function says(
  visitorId: string,
  message: Record<string, unknown>,
  about: { name?: string; email?: string; phone?: string } = {},
) {
  const clientId = `client-${T}-${++seq}`;
  const id = newId("webhookEvent");
  await db.insert(schema.webhookEvent).values({
    id,
    provider: "webchat",
    object: "webchat",
    dedupeKey: clientId,
    payload: {
      object: "webchat",
      account: key,
      visitor: { id: visitorId, name: null, email: null, phone: null, ...about },
      message: { id: clientId, at: new Date().toISOString(), ...message },
      page: { url: "https://lumen.example/pricing", title: "Pricing" },
    },
  });
  await work({ data: { eventId: id } } as never);
  const [row] = await db
    .select()
    .from(schema.message)
    .where(eq(schema.message.externalId, webchatInboundId(visitorId, clientId)));
  return row;
}
const chatRow = async (id: string) => {
  const [row] = await db.select().from(schema.conversation).where(eq(schema.conversation.id, id));
  assert.ok(row);
  return row;
};
const contactRow = async (id: string | null) =>
  (
    await db
      .select()
      .from(schema.contact)
      .where(eq(schema.contact.id, id ?? ""))
  )[0];

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Web worker", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Marina", slug: "marina" });
  const account = {
    organizationId: org,
    branchId: branch,
    credentials: encryptSecret({ accessToken: "x" }, process.env.CHANNEL_SECRET_KEY as string),
  };
  await db.insert(schema.channelAccount).values([
    { ...account, id: channel, type: "webchat", provider: "relay", externalId: key, displayName: "Site" },
    { ...account, id: whatsapp, type: "whatsapp", provider: "meta", externalId: `pn${T}`, displayName: "WA" },
  ]);
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.delete(schema.webhookEvent).where(eq(schema.webhookEvent.provider, "webchat"));
  await pg.end();
  redis.disconnect();
});

describe("a visitor's message", () => {
  it("opens a chat with a new contact, always open for a reply, and tells automations", async () => {
    const visitor = newVisitor();
    const first = await says(visitor, { type: "text", text: "Hello" });
    const second = await says(visitor, { type: "text", text: "STOP" });
    assert.ok(first && second);
    assert.equal(first.conversationId, second.conversationId);
    assert.deepEqual((first.content as { context: { page: unknown } }).context.page, {
      url: "https://lumen.example/pricing",
      title: "Pricing",
    });
    const chat = await chatRow(first.conversationId);
    assert.ok(chat.windowExpiresAt && chat.windowExpiresAt.getFullYear() > 2090);
    const contact = await contactRow(chat.contactId);
    assert.equal(contact?.source, "website");
    assert.equal(contact?.phone, null);
    const [identity] = await db
      .select()
      .from(schema.contactIdentity)
      .where(eq(schema.contactIdentity.contactId, contact?.id ?? ""));
    assert.equal(identity?.username, `Visitor ${visitor.slice(-4).toUpperCase()}`);
    assert.deepEqual(
      heard.slice(-2).map((e) => [e.text, e.optOut]),
      [
        ["Hello", null],
        ["STOP", null],
      ],
    );
  });

  it("never joins someone else's contact by a typed number or email, nor they the visitor's", async () => {
    const customer = newId("contact");
    const phone = `9715099${String(Date.now()).slice(-5)}`;
    await db.insert(schema.contact).values({
      id: customer,
      organizationId: org,
      branchId: branch,
      name: "Real customer",
      phone,
      email: "real@customer.example",
    });
    const row = await says(
      newVisitor(),
      { type: "text", text: "It's me" },
      { name: "Impostor", phone, email: "real@customer.example" },
    );
    const chat = await chatRow(row?.conversationId ?? "");
    assert.notEqual(chat.contactId, customer);
    const typed = await contactRow(chat.contactId);
    assert.deepEqual([typed?.name, typed?.phone, typed?.email], ["Impostor", phone, "real@customer.example"]);

    // The other way round: the number's owner turns up on WhatsApp after the visitor typed it.
    const theirs = `9715088${String(Date.now()).slice(-5)}`;
    const early = await says(newVisitor(), { type: "text", text: "Hi" }, { phone: theirs });
    const visitorsContact = (await chatRow(early?.conversationId ?? "")).contactId;
    const [wa] = await db.select().from(schema.channelAccount).where(eq(schema.channelAccount.id, whatsapp));
    const opened = await openDirectChat(db, {
      scope: "waba",
      fallbackScope: "waba",
      orgId: org,
      branchId: branch,
      channel: wa as never,
      phone: theirs,
      assignedUserId: null,
    });
    assert.ok(opened.ok);
    assert.notEqual((await chatRow(opened.conversationId)).contactId, visitorsContact);
  });

  it("carries a tap with the message it answers", async () => {
    const visitor = newVisitor();
    const first = await says(visitor, { type: "text", text: "Hi" });
    const question = newId("message");
    await db.insert(schema.message).values({
      id: question,
      organizationId: org,
      conversationId: first?.conversationId ?? "",
      channelAccountId: channel,
      direction: "outbound",
      senderType: "ai_agent",
      type: "interactive",
      content: { type: "interactive", kind: "buttons", options: [{ id: "o1", title: "5:30" }] },
      externalId: `relay:${question}`,
      status: "accepted",
      sentAt: new Date(),
    });
    const option = { id: "o1", title: "5:30" };
    const tap = await says(visitor, { type: "tap", list: false, option, replyTo: `relay:${question}` });
    assert.equal(tap?.replyToMessageId, question);
    assert.deepEqual(heard.at(-1)?.reply, option);
  });
});

describe("answering a visitor", () => {
  const send = createOutboxProcessor({ db, redis });
  async function outgoing(conversationId: string, type: string, content: Record<string, unknown>) {
    const id = newId("message");
    await db.insert(schema.message).values({
      id,
      organizationId: org,
      conversationId,
      channelAccountId: channel,
      direction: "outbound",
      senderType: "user",
      type,
      content: { type, ...content },
      status: "queued",
      sentAt: new Date(),
    });
    await send({
      data: { messageId: id },
      attemptsMade: 0,
      opts: { attempts: 1 },
      timestamp: Date.now(),
    } as never).catch(() => undefined);
    return (await db.select().from(schema.message).where(eq(schema.message.id, id)))[0];
  }

  it("sends by telling their windows, and refuses what the window can't show", async () => {
    const visitor = newVisitor();
    const row = await says(visitor, { type: "text", text: "Hi" });
    told.length = 0;
    const sent = await outgoing(row?.conversationId ?? "", "text", { text: "Hello!" });
    assert.equal(sent?.status, "accepted");
    assert.equal(sent?.externalId, `relay:${sent?.id}`);
    assert.deepEqual(told, [{ channel: webchatChannel(visitor), type: "message" }]);
    const ask = await outgoing(row?.conversationId ?? "", "interactive", {
      kind: "location_request",
      body: "Where?",
    });
    assert.equal(ask?.status, "failed");
    assert.match(String((ask?.error as { message?: string })?.message), /can't show/);
  });

  it("shows them that the team is typing, or has read their message", async () => {
    const visitor = newVisitor();
    const row = await says(visitor, { type: "text", text: "Hi" });
    const signal = createSignalProcessor({ db });
    told.length = 0;
    for (const kind of ["typing", "read"])
      await signal({ data: { kind, conversationId: row?.conversationId, messageId: row?.id } } as never);
    assert.deepEqual(told, [
      { channel: webchatChannel(visitor), type: "typing" },
      { channel: webchatChannel(visitor), type: "read" },
    ]);
  });
});
