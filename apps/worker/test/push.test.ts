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
  await db.insert(schema.session).values({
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
    await db.insert(schema.member).values({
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
    assert.deepEqual(m?.data, {
      conversationId: chat,
      messageId: message,
      branchId: branch,
      waiting: "2",
    });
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

describe("the widget on the home screen", () => {
  it("is told how many wait in that branch, as this person sees it", async () => {
    const waiting = { status: "open" as const, lastReal: "inbound:contact", lastRealAt: new Date() };
    await db.update(schema.conversation).set(waiting).where(eq(schema.conversation.organizationId, org));
    await phone(owner);
    await phone(agent);
    await tell();
    const counts = Object.fromEntries(sent.map((m) => [m.to, m.data.waiting]));
    assert.equal(counts[token(owner)], "2");
    assert.ok(sent.every((m) => m.data.branchId === branch && m._contentAvailable === true));
    // Answered: one fewer, with the next message.
    sent = [];
    await db
      .update(schema.conversation)
      .set({ lastReal: "outbound:user" })
      .where(eq(schema.conversation.id, assigned));
    await tell();
    assert.equal(sent[0]?.data.waiting, "1");
  });
});

describe("a customer calls", () => {
  const callId = id("call");
  const call = (over: Partial<typeof schema.call.$inferInsert> = {}) =>
    db
      .insert(schema.call)
      .values({
        id: callId,
        organizationId: org,
        branchId: branch,
        channelAccountId: id("ch"),
        conversationId: assigned,
        externalId: callId,
        direction: "inbound",
        status: "ringing",
        ringingAt: new Date(),
        ...over,
      })
      .onConflictDoUpdate({
        target: schema.call.id,
        set: { status: "ringing", answeredByUserId: null, answeredByAgentId: null, ...over },
      });
  const ring = () => tell({ conversationId: assigned, messageId: null, why: "call", callId });
  const look = () => {
    const job = queued.filter((q) => q.name === "call").at(-1);
    queued = [];
    sent = [];
    return run({ name: "call", data: job?.data } as never);
  };

  it("rings for everyone who may answer, whoever has the chat, and not for the others", async () => {
    await call();
    await phone(owner, { when: "needed" });
    await phone(agent);
    await phone(outsider);
    await ring();
    assert.deepEqual(told(), [token(agent), token(owner)].sort());
    const [m] = sent;
    assert.match(m?.title ?? "", /^Fatima is calling$/);
    assert.deepEqual([m?.sound, m?.channelId, m?.ttl], ["ring.wav", "calls", 45]);
    assert.equal(m?.data.callId, callId);
  });

  it("is silent in quiet hours, and doesn't ring where notifications are off", async () => {
    await call();
    await phone(owner, { quiet: { from: 0, to: 1439 }, timezone: "UTC" });
    await phone(agent, { when: "off" });
    await ring();
    // The last minute of a day isn't in those quiet hours.
    if (new Date().getUTCHours() * 60 + new Date().getUTCMinutes() < 1439)
      assert.deepEqual(
        sent.map((m) => [m.to, m.sound, m.channelId]),
        [[token(owner), null, "quiet"]],
      );
  });

  it("says afterwards who answered, but not to them, and never twice", async () => {
    await call();
    await phone(owner);
    await phone(agent);
    await ring();
    await look();
    assert.deepEqual([sent.length, queued.length], [0, 1], "it still rings: look again later");
    await call({ status: "active", answeredByUserId: agent });
    await look();
    assert.deepEqual(
      sent.map((m) => [m.to, m.body, m.sound, m.collapseId]),
      [[token(owner), `${agent} answered this call`, null, callId]],
    );
    assert.ok(!queued.some((q) => q.name === "call"));
  });

  it("says when it was missed, and doesn't ring for one that's over", async () => {
    await call();
    await phone(owner);
    await ring();
    await call({ status: "missed" });
    await look();
    assert.equal(sent[0]?.body, "Missed voice call");
    sent = [];
    await ring();
    assert.deepEqual(sent, []);
  });

  it("doesn't ring when the AI agent always picks up", async () => {
    await call();
    await phone(owner);
    const agentId = id("agt");
    await db.insert(schema.aiAgent).values({
      id: agentId,
      organizationId: org,
      branchId: branch,
      name: "Mira",
      status: "live",
      answerCalls: "always",
      handoff: {} as never,
    });
    await ring();
    await db.delete(schema.aiAgent).where(eq(schema.aiAgent.id, agentId));
    assert.deepEqual(sent, []);
    await ring();
    assert.equal(sent.length, 1);
  });
});
