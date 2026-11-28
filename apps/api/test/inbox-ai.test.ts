import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/*
 * The inbox's AI views over HTTP, on the local drill database (never real data): which open chats the
 * AI agent is answering, which need a person (the customer wrote last, or the agent handed over and no
 * one has replied), which the agent finished; the agent's name on its messages; drafts refuse cleanly.
 * Run: npx tsx --env-file=../../.env --test test/inbox-ai.test.ts
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "inbox tests only run on a local database");

const { newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_ai${T}`;
const branch = `br_ai${T}`;
const number = `ch_ai${T}`;
const agentId = `aia_${T}`;
const PASSWORD = "Inbox-test-1234";
let userId = "";
let cookie = "";
const conv: Record<string, string> = {};
const msgId: Record<string, string> = {};

const call = async (method: string, path: string) => {
  const res = await app.request(`/api${path}`, { method, headers: { cookie } });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, body };
};

type Msg = {
  key?: string;
  direction: "inbound" | "outbound";
  senderType: "contact" | "user" | "ai_agent";
  type?: string;
  content?: Record<string, unknown>;
};

let clock = Date.now() - 60 * 60_000;
async function say(chat: string, m: Msg) {
  const id = newId("message");
  if (m.key) msgId[m.key] = id;
  clock += 60_000;
  await db.insert(schema.message).values({
    id,
    organizationId: org,
    conversationId: conv[chat] as string,
    channelAccountId: number,
    direction: m.direction,
    senderType: m.senderType,
    senderUserId: m.senderType === "user" ? userId : null,
    type: m.type ?? "text",
    content: m.content ?? { type: "text", text: "hi" },
    status: m.direction === "inbound" ? "received" : "sent",
    sentAt: new Date(clock),
  });
}

async function chat(key: string, hold = false) {
  const contactId = newId("contact");
  const identityId = newId("contactIdentity");
  const phone = `9715${Math.floor(Math.random() * 1e8)}`;
  await db
    .insert(schema.contact)
    .values({ id: contactId, organizationId: org, branchId: branch, name: key, phone });
  await db.insert(schema.contactIdentity).values({
    id: identityId,
    organizationId: org,
    contactId,
    branchId: branch,
    channelType: "whatsapp",
    scope: "waba",
    externalId: phone,
  });
  conv[key] = newId("conversation");
  await db.insert(schema.conversation).values({
    id: conv[key],
    organizationId: org,
    branchId: branch,
    channelAccountId: number,
    kind: "direct",
    contactId,
    contactIdentityId: identityId,
    status: "open",
    lastMessageAt: new Date(),
    ...(hold ? { automationRunId: `run_${key}`, aiAgentId: agentId } : {}),
  });
}

const customer = { direction: "inbound", senderType: "contact" } as const;
const mira = (text = "Sure!") =>
  ({
    direction: "outbound",
    senderType: "ai_agent",
    content: { type: "text", text, aiAgentId: agentId },
  }) as const;
const teammate = { direction: "outbound", senderType: "user" } as const;

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Inbox AI test", slug: `inbox-ai-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "growth" });
  await db
    .insert(schema.branch)
    .values({ id: branch, organizationId: org, name: "Marina", slug: `m-${T}`, timezone: "Asia/Dubai" });
  await db.insert(schema.channelAccount).values({
    id: number,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_${number}`,
    displayName: "Front desk",
    credentials: "test",
    status: "active",
    branchId: branch,
  });
  await ensureBuiltInRoles(db, org);
  await db.insert(schema.aiAgent).values({
    id: agentId,
    organizationId: org,
    branchId: branch,
    name: "Mira",
    handoff: { when: "", message: "", assignToUserId: null },
  } as typeof schema.aiAgent.$inferInsert);

  const email = `owner.${T}@inbox.test`;
  const r = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: `Owner ${T}` } });
  userId = r.user.id;
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, userId));
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId, role: "owner", createdAt: new Date() });
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
  cookie = (res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""])
    .map((c) => c.split(";")[0])
    .join("; ");

  // Mira is answering this one now.
  await chat("answering", true);
  await say("answering", customer);
  // The customer wrote last and no one answered.
  await chat("waiting");
  await say("waiting", customer);
  // Mira answered, said a person is coming, and left a hand-over note (marked).
  await chat("handedOver");
  await say("handedOver", customer);
  await say("handedOver", { ...mira("Someone from billing will reply here."), key: "miraReply" });
  await say("handedOver", {
    direction: "outbound",
    senderType: "ai_agent",
    type: "note",
    content: {
      type: "note",
      text: "Mira handed this chat over: billing question.\nCharged twice for the 4 Nov visit.",
      mentions: [],
      aiAgentId: agentId,
      handoff: { reason: "billing question", summary: "Charged twice for the 4 Nov visit." },
    },
  });
  // The same from before hand-overs were marked: only the note's words say so.
  await chat("oldHandover");
  await say("oldHandover", customer);
  await say("oldHandover", mira("A person will reply soon."));
  await say("oldHandover", {
    direction: "outbound",
    senderType: "ai_agent",
    type: "note",
    content: {
      type: "note",
      text: "Mira handed this chat over: a long chat.\nAsked about prices.",
      mentions: [],
      aiAgentId: agentId,
    },
  });
  // Mira answered and that was it.
  await chat("done");
  await say("done", customer);
  await say("done", mira());
  // A teammate already replied.
  await chat("replied");
  await say("replied", customer);
  await say("replied", teammate);
  // Imported phone-app history only: nobody's waiting in Relay.
  await chat("history");
  await say("history", { ...customer, content: { type: "text", text: "old", via: "phone_app_history" } });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  if (userId) await db.delete(schema.user).where(eq(schema.user.id, userId));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  process.exit(0);
});

type Row = { id: string; aiState: string | null; aiAgent: { name: string } | null };
const rows = (body: Record<string, unknown>) => (body.conversations as Row[] | undefined) ?? [];
const keyOf = (id: string) => Object.keys(conv).find((k) => conv[k] === id);

describe("inbox AI views", () => {
  it("tags each open chat with who has it", async () => {
    const res = await call("GET", `/conversations?branch=${branch}&view=open`);
    assert.equal(res.status, 200);
    const state = Object.fromEntries(rows(res.body).map((r) => [keyOf(r.id), r.aiState]));
    assert.deepEqual(state, {
      answering: "ai",
      waiting: "needs_you",
      handedOver: "needs_you",
      oldHandover: "needs_you",
      done: "done",
      replied: null,
      history: null,
    });
    const answering = rows(res.body).find((r) => r.id === conv.answering);
    assert.deepEqual(answering?.aiAgent, { name: "Mira" });
  });

  it("lists Needs you and With AI agent, with counts", async () => {
    const needs = await call("GET", `/conversations?branch=${branch}&view=needs_you`);
    assert.deepEqual(
      rows(needs.body)
        .map((r) => keyOf(r.id))
        .sort(),
      ["handedOver", "oldHandover", "waiting"],
    );
    const ai = await call("GET", `/conversations?branch=${branch}&view=ai`);
    assert.deepEqual(
      rows(ai.body).map((r) => keyOf(r.id)),
      ["answering"],
    );
    const counts = await call("GET", `/conversations/counts?branch=${branch}`);
    assert.equal(counts.body.needs_you, 3);
    assert.equal(counts.body.ai, 1);
  });

  it("a teammate's reply after the hand-over clears Needs you", async () => {
    await say("handedOver", teammate);
    const needs = await call("GET", `/conversations?branch=${branch}&view=needs_you`);
    assert.ok(!rows(needs.body).some((r) => r.id === conv.handedOver));
  });

  it("names the AI agent on its replies and notes", async () => {
    const res = await call("GET", `/conversations/${conv.handedOver}/messages`);
    const messages = res.body.messages as {
      id: string;
      type: string;
      sender: { kind: string; name: string };
    }[];
    const reply = messages.find((m) => m.id === msgId.miraReply);
    assert.deepEqual(
      { kind: reply?.sender.kind, name: reply?.sender.name },
      { kind: "ai_agent", name: "Mira" },
    );
    const note = messages.find((m) => m.type === "note");
    assert.equal(note?.sender.name, "Mira");
  });

  it("returns the customer's tags with the chat", async () => {
    const res = await call("GET", `/conversations/${conv.waiting}`);
    assert.deepEqual((res.body.contact as { tagIds: string[] }).tagIds, []);
  });

  it("a draft refuses clearly when the agent can't write one", async () => {
    // The agent hasn't been taught yet (or the server has no AI key): nothing is called.
    const res = await call("POST", `/conversations/${conv.waiting}/draft`);
    assert.equal(res.status, 422);
    assert.ok(["not_ready", "ai_not_configured"].includes(String(res.body.error)), String(res.body.error));
  });
});
