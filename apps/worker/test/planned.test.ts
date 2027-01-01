import assert from "node:assert/strict";
import { after, before, beforeEach, it } from "node:test";
import type { PushNews } from "@relay/core/push";

/*
 * Replies written for later, when it's time, on the local drill database: they go once, in order, from whoever
 * wrote them; and what can't go stays and says why. Nothing leaves this computer.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? DRILL;
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { createDb, eq, schema, sql } = await import("@relay/db");
const { createPlannedSender } = await import("../src/planned/send");

const { db, sql: pg } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_pw${T}`;
const branch = `br_pw${T}`;
const channel = `ch_pw${T}`;
const asha = `u_pw${T}`;
const chat = `conv_pw${T}`;
const hour = 3600_000;

const queued: string[] = [];
const told: PushNews[] = [];
const cancelled: string[] = [];
let run: { status: string; labels: Record<string, unknown> } | null = null;
const sendPlanned = createPlannedSender({
  db,
  redis: { publish: async () => 1 } as never,
  outbox: { add: async (_name, data) => void queued.push((data as { messageId: string }).messageId) },
  outboxJobOptions: {},
  kairos: {
    getRun: async () => (run ? { run } : null),
    cancel: async (id: string) => void cancelled.push(id),
  } as never,
  tellPhones: async (news) => void told.push(news),
});

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Pw", slug: org, createdAt: new Date() });
  await db.insert(schema.user).values({
    id: asha,
    name: "Asha Nair",
    email: `${asha}@planned.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    branchId: branch,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_${T}`,
    displayName: "Front desk",
    credentials: "test",
    status: "active",
  });
  const contactId = newId("contact");
  await db.insert(schema.contact).values({ id: contactId, organizationId: org, branchId: branch, name: "P" });
  const identity = newId("contactIdentity");
  await db.insert(schema.contactIdentity).values({
    id: identity,
    organizationId: org,
    contactId,
    branchId: branch,
    channelType: "whatsapp",
    scope: "test",
    externalId: `p${T}`,
  });
  await db.insert(schema.conversation).values({
    id: chat,
    organizationId: org,
    branchId: branch,
    channelAccountId: channel,
    contactId,
    contactIdentityId: identity,
  });
});
beforeEach(async () => {
  queued.length = told.length = cancelled.length = 0;
  run = null;
  await db.delete(schema.plannedMessage).where(eq(schema.plannedMessage.conversationId, chat));
  await db.delete(schema.message).where(eq(schema.message.conversationId, chat));
  await db.delete(schema.member).where(eq(schema.member.organizationId, org));
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId: asha, role: "owner", createdAt: new Date() });
  await db
    .update(schema.channelAccount)
    .set({ status: "active" })
    .where(eq(schema.channelAccount.id, channel));
  await db
    .update(schema.conversation)
    .set({ windowExpiresAt: new Date(Date.now() + hour), lastInboundAt: null, automationRunId: null })
    .where(eq(schema.conversation.id, chat));
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.delete(schema.user).where(eq(schema.user.id, asha));
  await pg.end();
});

const plan = async (text: string, over: Partial<typeof schema.plannedMessage.$inferInsert> = {}) => {
  const id = newId("plannedMessage");
  await db.insert(schema.plannedMessage).values({
    id,
    organizationId: org,
    conversationId: chat,
    userId: asha,
    sendAt: new Date(Date.now() - 1000),
    type: "text",
    content: { type: "text", text },
    ...over,
  });
  return id;
};
const planned = () =>
  db.select().from(schema.plannedMessage).where(eq(schema.plannedMessage.conversationId, chat));
const messages = () =>
  db
    .select()
    .from(schema.message)
    .where(eq(schema.message.conversationId, chat))
    .orderBy(schema.message.sentAt, sql`ctid`);
/** Runs on the whole drill database: only this chat counts here. */
const reasonOf = async () => (await planned())[0]?.reason ?? null;

it("sends what's due, in order, from whoever wrote it, and leaves the rest", async () => {
  await plan("first", { createdAt: new Date(Date.now() - 5000) });
  await plan("second", { createdAt: new Date(Date.now() - 4000) });
  await plan("tomorrow", { sendAt: new Date(Date.now() + 20 * hour) });
  await sendPlanned();
  const sent = await messages();
  assert.deepEqual(
    sent.map((m) => [m.content.text, m.senderUserId, m.senderType, m.status]),
    [
      ["first", asha, "user", "queued"],
      ["second", asha, "user", "queued"],
    ],
  );
  assert.deepEqual(
    queued,
    sent.map((m) => m.id),
  );
  assert.deepEqual(
    (await planned()).map((p) => p.content.text),
    ["tomorrow"],
  );
  assert.equal(told.length, 0);
});

it("sends one once, also when two workers look at the same time", async () => {
  await plan("once");
  await Promise.all([sendPlanned(), sendPlanned(), sendPlanned()]);
  assert.equal((await messages()).length, 1);
});

it("keeps what WhatsApp won't take any more, and tells its writer", async () => {
  await db
    .update(schema.conversation)
    .set({ windowExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.conversation.id, chat));
  await plan("too late");
  await sendPlanned();
  assert.equal((await messages()).length, 0);
  assert.match((await reasonOf()) ?? "", /24 hours were over/);
  assert.deepEqual([told[0]?.why, told[0]?.userId], ["not_sent", asha]);
  // And not again and again.
  await sendPlanned();
  assert.equal(told.length, 1);
});

it("sends a template also after the 24 hours", async () => {
  await db.update(schema.conversation).set({ windowExpiresAt: null }).where(eq(schema.conversation.id, chat));
  await plan("x", { type: "template", content: { type: "template", name: "reminder", body: "See you" } });
  await sendPlanned();
  assert.equal((await messages())[0]?.type, "template");
});

it("stays when the customer wrote first, if that was asked", async () => {
  const before = new Date(Date.now() - 60_000);
  await db
    .update(schema.conversation)
    .set({ lastInboundAt: new Date() })
    .where(eq(schema.conversation.id, chat));
  await plan("still there?", { onlyIfSilent: true, createdAt: before });
  await sendPlanned();
  assert.match((await reasonOf()) ?? "", /wrote first/);
  await db.delete(schema.plannedMessage).where(eq(schema.plannedMessage.conversationId, chat));
  await plan("anyway", { createdAt: before });
  await sendPlanned();
  assert.equal((await messages()).length, 1);
});

it("stays when its writer left the team, or the number isn't connected", async () => {
  await db.delete(schema.member).where(eq(schema.member.organizationId, org));
  await plan("x");
  await sendPlanned();
  assert.match((await reasonOf()) ?? "", /isn't in your team/);
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId: asha, role: "owner", createdAt: new Date() });
  await db.delete(schema.plannedMessage).where(eq(schema.plannedMessage.conversationId, chat));
  await db
    .update(schema.channelAccount)
    .set({ status: "disconnected" })
    .where(eq(schema.channelAccount.id, channel));
  await plan("x");
  await sendPlanned();
  assert.match((await reasonOf()) ?? "", /Front desk isn't connected/);
  assert.equal((await messages()).length, 0);
});

it("makes the chat's automation step aside, unless that one stays on", async () => {
  const inCharge = () =>
    db.update(schema.conversation).set({ automationRunId: "run_1" }).where(eq(schema.conversation.id, chat));
  const now = async () =>
    (await db.select().from(schema.conversation).where(eq(schema.conversation.id, chat)))[0]?.automationRunId;
  run = { status: "running", labels: { stopOnAgentReply: false } };
  await inCharge();
  await plan("a");
  await sendPlanned();
  assert.equal(await now(), "run_1");
  run = { status: "running", labels: {} };
  await plan("b");
  await sendPlanned();
  assert.equal(await now(), null);
  assert.deepEqual(cancelled, ["run_1"]);
});

it("takes up again what a stopped worker left behind", async () => {
  await plan("lost", { status: "sending", updatedAt: new Date(Date.now() - 10 * 60_000) });
  await plan("busy", { status: "sending", updatedAt: new Date() });
  await sendPlanned();
  assert.deepEqual(
    (await messages()).map((m) => m.content.text),
    ["lost"],
  );
});
