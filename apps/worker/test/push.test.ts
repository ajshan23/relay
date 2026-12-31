import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import type { PushSettings } from "@relay/core/push";
import type { PushMessage } from "../src/push/expo";

/*
 * Who is told about a chat on their phone, on the local drill database, with a stand-in for Expo. One company,
 * one branch and these people: owner, agent (sees every chat of the branch), outsider (another branch only).
 */

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = URL;

const { newId } = await import("@relay/core");
const { defaultPushSettings } = await import("@relay/core/push");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createPushProcessor } = await import("../src/push/send");

const { db, sql } = createDb(URL);
const T = Date.now().toString(36);
const id = (x: string) => `${x}_pu${T}`;
const org = id("org");
const [branch, other] = [id("br1"), id("br2")];
const [owner, agent, outsider] = [id("owner"), id("agent"), id("outsider")];
const [chat, assigned, message] = [id("conv"), id("conv2"), id("msg")];

let sent: PushMessage[] = [];
let queued: { name: string; data: unknown }[] = [];
let answer: (
  m: PushMessage,
) => { status: "ok"; id: string } | { status: "error"; message: string; error: string };
let presence: Record<string, string> = {};
const run = createPushProcessor({
  db,
  redis: { hgetall: async () => presence },
  expo: {
    send: async (messages) => {
      sent.push(...messages);
      return messages.map((m) => answer(m));
    },
    receipts: async (ids) =>
      new Map(
        ids.map((x) => [x, { status: "error", message: "gone", error: "DeviceNotRegistered" }] as const),
      ),
  },
  queue: { add: (async (name: string, data: unknown) => queued.push({ name, data })) as never },
});
const tell = (over: object = {}) =>
  run({
    name: "tell",
    data: { organizationId: org, conversationId: chat, messageId: message, why: "message", ...over },
  } as never);
const told = () => sent.map((m) => m.to).sort();
const token = (who: string) => `ExponentPushToken[${who}]`;

async function phone(
  who: string,
  settings: Partial<PushSettings> = {},
  expiresAt = new Date(Date.now() + 1e8),
) {
  const sessionId = `ses_${who}${Math.random().toString(36).slice(2)}`;
  await db
    .insert(schema.session)
    .values({
      id: sessionId,
      token: sessionId,
      userId: who,
      expiresAt,
      updatedAt: new Date(),
      activeOrganizationId: org,
    });
  await db.insert(schema.pushDevice).values({
    id: newId("pushDevice"),
    sessionId,
    userId: who,
    token: token(who),
    platform: "ios",
    settings: { ...defaultPushSettings, ...settings },
  });
  return sessionId;
}

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Push test", slug: `push-${T}`, createdAt: new Date() });
  await db.insert(schema.branch).values([
    { id: branch, organizationId: org, name: "One", slug: "one" },
    { id: other, organizationId: org, name: "Two", slug: "two" },
  ]);
  for (const u of [owner, agent, outsider]) {
    await db.insert(schema.user).values({ id: u, name: u, email: `${u}@push.test` });
    await db
      .insert(schema.member)
      .values({
        id: `m${u}`,
        organizationId: org,
        userId: u,
        role: u === owner ? "owner" : "member",
        createdAt: new Date(),
      });
  }
  const roles = await ensureBuiltInRoles(db, org);
  const agentRole = roles.agent?.id ?? "";
  await db.insert(schema.memberGrant).values(
    [
      { userId: agent, branchIds: [branch] },
      { userId: outsider, branchIds: [other] },
    ].map((g) => ({
      ...g,
      id: newId("member"),
      organizationId: org,
      roleId: agentRole,
      allBranches: false,
      allNumbers: true,
      numberIds: [],
    })),
  );
  await db.insert(schema.channelAccount).values({
    id: id("ch"),
    organizationId: org,
    branchId: branch,
    type: "whatsapp",
    provider: "meta",
    externalId: id("pn"),
    displayName: "WhatsApp",
    credentials: "-",
  });
  await db
    .insert(schema.contact)
    .values({ id: id("ct"), organizationId: org, branchId: branch, name: "Fatima" });
  const identities = [id("ci1"), id("ci2")];
  await db.insert(schema.contactIdentity).values(
    identities.map((x) => ({
      id: x,
      organizationId: org,
      contactId: id("ct"),
      branchId: branch,
      channelType: "whatsapp" as const,
      scope: "s",
      externalId: x,
    })),
  );
  await db.insert(schema.conversation).values(
    [chat, assigned].map((x, i) => ({
      id: x,
      organizationId: org,
      branchId: branch,
      channelAccountId: id("ch"),
      contactId: id("ct"),
      contactIdentityId: identities[i],
      windowExpiresAt: new Date(Date.now() + 3600_000),
      assignedUserId: i ? agent : null,
    })),
  );
  await db.insert(schema.message).values(
    [chat, assigned].map((x, i) => ({
      id: i ? id("msg2") : message,
      organizationId: org,
      conversationId: x,
      channelAccountId: id("ch"),
      direction: "inbound" as const,
      senderType: "contact" as const,
      type: "text",
      content: { type: "text", text: "It hurts a lot" },
      status: "received" as const,
      sentAt: new Date(),
    })),
  );
});
beforeEach(async () => {
  sent = [];
  queued = [];
  presence = {};
  answer = (m) => ({ status: "ok", id: `r-${m.to}` });
  await db.delete(schema.session).where(eq(schema.session.activeOrganizationId, org));
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const u of [owner, agent, outsider]) await db.delete(schema.user).where(eq(schema.user.id, u));
  await sql.end();
});

describe("A customer writes", () => {
  it("tells everyone who may see the chat, and nobody else", async () => {
    for (const u of [owner, agent, outsider]) await phone(u);
    await tell();
    assert.deepEqual(told(), [token(agent), token(owner)].sort());
    const m = sent[0];
    assert.equal(m?.title, "Fatima");
    assert.equal(m?.body, "It hurts a lot");
    assert.equal(m?.sound, "default");
    assert.equal(m?.categoryId, "reply");
    assert.deepEqual(m?.data, { conversationId: chat, messageId: message });
    assert.equal(m?.badge, 2);
  });

  it("tells only its assignee when it has one", async () => {
    await phone(owner);
    await phone(agent);
    await tell({ conversationId: assigned, messageId: id("msg2") });
    assert.deepEqual(told(), [token(agent)]);
  });

  it("doesn't tell someone who has the chat open on a computer, but does once they've gone", async () => {
    await phone(owner);
    presence = { [owner]: JSON.stringify({ state: "viewing", at: Date.now() - 5_000 }) };
    await tell();
    assert.deepEqual(told(), []);
    presence = { [owner]: JSON.stringify({ state: "viewing", at: Date.now() - 60_000 }) };
    await tell();
    assert.deepEqual(told(), [token(owner)]);
  });

  it("goes by each phone's own choices", async () => {
    await phone(owner, { when: "needed" });
    await phone(agent, { quiet: { from: 0, to: 1439 }, showText: false });
    await tell();
    assert.deepEqual(told(), [token(agent)]);
    assert.equal(sent[0]?.sound, null);
    assert.equal(sent[0]?.interruptionLevel, "passive");
    assert.equal(sent[0]?.body, "New message");
    sent = [];
    await tell({ why: "needed" });
    assert.deepEqual(told(), [token(owner)]);
  });
});

it("a hand-over says why", async () => {
  await phone(owner, { when: "needed" });
  await tell({ messageId: null, why: "needed", reason: "Pain after a treatment" });
  assert.equal(sent[0]?.title, "Fatima needs you: pain after a treatment");
});

describe("Phones that are gone", () => {
  const left = async () =>
    (await db.select().from(schema.pushDevice).where(eq(schema.pushDevice.userId, owner))).length;
  it("signed out or expired hear nothing", async () => {
    const session = await phone(owner);
    await db.delete(schema.session).where(eq(schema.session.id, session));
    assert.equal(await left(), 0);
    await phone(agent, {}, new Date(Date.now() - 1000));
    await tell();
    assert.deepEqual(told(), []);
  });
  it("are forgotten when Expo says so at once, or in the receipt", async () => {
    await phone(owner);
    answer = () => ({ status: "error", message: "gone", error: "DeviceNotRegistered" });
    await tell();
    assert.equal(await left(), 0);
    await phone(owner);
    answer = () => ({ status: "ok", id: "r1" });
    await tell();
    assert.equal(await left(), 1);
    assert.equal(queued[0]?.name, "receipts");
    await run({ name: "receipts", data: queued[0]?.data } as never);
    assert.equal(await left(), 0);
  });
});
