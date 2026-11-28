import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/*
 * Today and Insights over HTTP, on the local drill database (never real data). A branch in Dubai with a
 * known week of chats (1–7 Nov 2026): one the AI agent answered alone, one it handed over, one a
 * teammate answered just after local midnight, imported history that must not count, and a chat in the
 * week before. Every number is checked by hand, plus who may see what.
 * Run: npx tsx --env-file=../../.env --test test/insights.test.ts
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(
  process.env.DATABASE_URL,
  /localhost|127\.0\.0\.1/,
  "insights tests only run on a local database",
);

const { newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_in${T}`;
const branch = `br_in${T}`;
const other = `br_io${T}`;
const number = `ch_in${T}`;
const agentId = `aia_in${T}`;
const PASSWORD = "Insights-test-1234";
const user: Record<string, string> = {};
const cookie: Record<string, string> = {};
const conv: Record<string, string> = {};
const contact: Record<string, string> = {};
const PERIOD = "from=2026-11-01&to=2026-11-07";

const call = async (as: string, path: string) => {
  const res = await app.request(`/api${path}`, { headers: { cookie: cookie[as] ?? "" } });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text);
  } catch {}
  return { status: res.status, body };
};

const at = (iso: string) => new Date(iso);

async function chat(
  key: string,
  opened: string,
  extra: Partial<typeof schema.conversation.$inferInsert> = {},
) {
  const contactId = newId("contact");
  const identityId = newId("contactIdentity");
  const phone = `9715${Math.floor(Math.random() * 1e8)}`;
  contact[key] = contactId;
  await db.insert(schema.contact).values({
    id: contactId,
    organizationId: org,
    branchId: branch,
    name: key,
    phone,
    createdAt: at(opened),
  });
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
    createdAt: at(opened),
    lastMessageAt: at(opened),
    ...extra,
  });
}

type Msg = {
  in?: boolean;
  by?: "ai_agent" | "user";
  type?: string;
  content?: Record<string, unknown>;
};
async function say(key: string, when: string, m: Msg) {
  const inbound = !!m.in;
  await db.insert(schema.message).values({
    id: newId("message"),
    organizationId: org,
    conversationId: conv[key] as string,
    channelAccountId: number,
    direction: inbound ? "inbound" : "outbound",
    senderType: inbound ? "contact" : (m.by ?? "user"),
    senderUserId: !inbound && (m.by ?? "user") === "user" ? user.owner : null,
    type: m.type ?? "text",
    content: m.content ?? {
      type: "text",
      text: "hi",
      ...(m.by === "ai_agent" ? { aiAgentId: agentId } : {}),
    },
    status: inbound ? "received" : "delivered",
    sentAt: at(when),
  });
}

async function person(
  key: string,
  role: "owner" | "manager" | "viewer",
  roles: Record<string, { id: string }>,
) {
  const email = `${key}.${T}@insights.test`;
  const r = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: `${key} ${T}` } });
  user[key] = r.user.id;
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, r.user.id));
  await db.insert(schema.member).values({
    id: newId("member"),
    organizationId: org,
    userId: r.user.id,
    role: role === "owner" ? "owner" : "member",
    createdAt: new Date(),
  });
  if (role !== "owner")
    await db.insert(schema.memberGrant).values({
      id: newId("memberGrant"),
      organizationId: org,
      userId: r.user.id,
      roleId: roles[role]?.id as string,
      allBranches: false,
      branchIds: [branch],
      allNumbers: true,
      numberIds: [],
    });
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
  cookie[key] = (res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""])
    .map((c) => c.split(";")[0])
    .join("; ");
}

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Insights test", slug: `insights-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "growth" });
  await db.insert(schema.branch).values([
    { id: branch, organizationId: org, name: "Marina", slug: `m-${T}`, timezone: "Asia/Dubai" },
    { id: other, organizationId: org, name: "JBR", slug: `j-${T}`, timezone: "Asia/Dubai" },
  ]);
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
  const roles = await ensureBuiltInRoles(db, org);
  await db.insert(schema.aiAgent).values({
    id: agentId,
    organizationId: org,
    branchId: branch,
    name: "Mira",
    handoff: { when: "", message: "", assignToUserId: null },
  } as typeof schema.aiAgent.$inferInsert);
  await person("owner", "owner", roles);
  await person("manager", "manager", roles);
  await person("viewer", "viewer", roles);

  // Mira alone: 30 s.
  await chat("aiAlone", "2026-11-02T08:00:00Z");
  await say("aiAlone", "2026-11-02T08:00:00Z", { in: true });
  await say("aiAlone", "2026-11-02T08:00:30Z", { by: "ai_agent" });
  // Mira replies (60 s), hands over, then a teammate.
  await chat("handedOver", "2026-11-03T10:00:00Z");
  await say("handedOver", "2026-11-03T10:00:00Z", { in: true });
  await say("handedOver", "2026-11-03T10:01:00Z", { by: "ai_agent" });
  await say("handedOver", "2026-11-03T10:01:05Z", {
    by: "ai_agent",
    type: "note",
    content: {
      type: "note",
      text: "Mira handed this chat over: billing question.\nCharged twice.",
      aiAgentId: agentId,
      handoff: { reason: "Billing question", summary: "Charged twice." },
    },
  });
  await say("handedOver", "2026-11-03T10:11:00Z", { by: "user" });
  // 21:30 UTC on the 3rd is 01:30 on the 4th in Dubai. A teammate answers in 10 minutes; closed on the 4th.
  await chat("lateNight", "2026-11-03T21:30:00Z");
  await say("lateNight", "2026-11-03T21:30:00Z", { in: true });
  await say("lateNight", "2026-11-03T21:40:00Z", { by: "user" });
  // Imported phone history never counts.
  await chat("history", "2026-11-02T09:00:00Z");
  await say("history", "2026-11-02T09:00:00Z", {
    in: true,
    content: { type: "text", text: "old", via: "phone_app_history" },
  });
  // The week before.
  await chat("lastWeek", "2026-10-30T09:00:00Z");
  await say("lastWeek", "2026-10-30T09:00:00Z", { in: true });
  await say("lastWeek", "2026-10-30T09:05:00Z", { by: "user" });
  // Closed: the trigger stamps closing time; set it back to the 4th (Dubai) as if closed then.
  await db
    .update(schema.conversation)
    .set({ status: "closed" })
    .where(eq(schema.conversation.id, conv.lateNight as string));
  await db
    .update(schema.conversation)
    .set({ closedAt: at("2026-11-04T06:00:00Z") })
    .where(eq(schema.conversation.id, conv.lateNight as string));

  await db.insert(schema.booking).values({
    id: newId("booking"),
    organizationId: org,
    branchId: branch,
    contactId: contact.handedOver,
    conversationId: conv.handedOver,
    title: "Cleaning",
    reference: `R${T}`,
    startsAt: at("2026-11-10T06:00:00Z"),
    endsAt: at("2026-11-10T06:30:00Z"),
    bookedBy: "ai",
    createdAt: at("2026-11-03T10:00:40Z"),
  } as typeof schema.booking.$inferInsert);
  for (const i of [1, 2])
    await db.insert(schema.aiGap).values({
      id: newId("aiGap"),
      organizationId: org,
      branchId: branch,
      agentId,
      conversationId: conv.handedOver,
      stepKey: `gap_${T}_${i}`,
      question: "Do you have parking?",
      createdAt: at("2026-11-03T10:00:50Z"),
    } as typeof schema.aiGap.$inferInsert);
  await db.insert(schema.aiUsage).values({
    id: newId("aiUsage"),
    organizationId: org,
    branchId: branch,
    agentId,
    stepKey: `usage_${T}`,
    kind: "reply",
    model: "test",
    inputTokens: 1,
    cachedTokens: 0,
    outputTokens: 1,
    costMicros: 1,
    credits: 3,
    latencyMs: 1,
    createdAt: at("2026-11-02T08:00:20Z"),
  } as typeof schema.aiUsage.$inferInsert);
  await db.insert(schema.call).values({
    id: newId("call"),
    organizationId: org,
    branchId: branch,
    channelAccountId: number,
    conversationId: conv.aiAlone,
    externalId: `call_${T}`,
    direction: "inbound",
    status: "ended",
    ringingAt: at("2026-11-05T07:00:00Z"),
    durationSec: 120,
    answeredByAgentId: agentId,
  } as typeof schema.call.$inferInsert);
  await db.insert(schema.broadcast).values({
    id: newId("broadcast"),
    organizationId: org,
    branchId: branch,
    name: "Check-up reminder",
    channelType: "whatsapp",
    content: {},
    audience: {},
    schedule: {},
    status: "completed",
    startedAt: at("2026-11-05T06:00:00Z"),
    total: 10,
    sent: 10,
    delivered: 9,
    read: 5,
    replied: 2,
  } as unknown as typeof schema.broadcast.$inferInsert);

  // Today: a customer waiting now, and a chat Mira is answering now.
  await chat("waitingNow", new Date(Date.now() - 20 * 60_000).toISOString());
  await say("waitingNow", new Date(Date.now() - 20 * 60_000).toISOString(), { in: true });
  await chat("miraNow", new Date(Date.now() - 5 * 60_000).toISOString(), {
    aiAgentId: agentId,
    automationRunId: `run_${T}`,
  });
  await say("miraNow", new Date(Date.now() - 5 * 60_000).toISOString(), { in: true });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of Object.values(user)) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  process.exit(0);
});

describe("insights", () => {
  it("overview counts the week, against the week before", async () => {
    const res = await call("owner", `/insights/overview?branch=${branch}&${PERIOD}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const t = res.body.totals as Record<string, number>;
    assert.equal(t.conversations, 3);
    assert.equal(t.messagesIn, 3);
    assert.equal(t.messagesOut, 4, "replies only: the hand-over note doesn't count");
    assert.equal(t.aiChats, 2);
    assert.equal(t.teamChats, 2);
    assert.equal(t.aiOnly, 1);
    assert.equal(t.handoffs, 1);
    assert.equal(
      t.newContacts,
      4,
      "the history chat's contact is new too, even though its messages don't count",
    );
    assert.equal(t.bookings, 1);
    assert.equal(t.aiBookings, 1);
    assert.equal(t.closed, 1);
    assert.equal(t.replyMedianSec, 60);
    assert.equal(Math.round(t.replyP90Sec ?? 0), 492);
    assert.equal(t.unanswered, 0);
    assert.equal((res.body.previous as Record<string, number>).conversations, 1);
  });

  it("buckets days in the branch's timezone", async () => {
    const res = await call("owner", `/insights/overview?branch=${branch}&${PERIOD}`);
    const daily = res.body.daily as {
      day: string;
      conversations: number;
      ai: number;
      team: number;
      closed: number;
    }[];
    assert.equal(daily.length, 7);
    const day = (d: string) => daily.find((x) => x.day === d);
    assert.equal(day("2026-11-02")?.conversations, 1);
    assert.equal(day("2026-11-03")?.conversations, 1, "the 21:30 UTC chat belongs to the 4th in Dubai");
    assert.equal(day("2026-11-04")?.conversations, 1);
    assert.equal(day("2026-11-04")?.closed, 1);
    const hours = res.body.hours as { dow: number; hour: number; count: number }[];
    assert.ok(
      hours.some((h) => h.dow === 3 && h.hour === 1),
      "01:30 on Wednesday 4 Nov, Dubai time",
    );
  });

  it("conversations report: reply times and teammates", async () => {
    const res = await call("manager", `/insights/conversations?branch=${branch}&${PERIOD}`);
    assert.equal(res.status, 200);
    const people = res.body.teammates as { id: string; replies: number; replyMedianSec: number }[];
    const owner = people.find((p) => p.id === user.owner);
    assert.equal(owner?.replies, 2);
    assert.equal(owner?.replyMedianSec, 600, "only the turn they answered first");
    const backlog = res.body.backlog as Record<string, number>;
    assert.ok(backlog.needsYou >= 1);
  });

  it("AI agent report", async () => {
    const res = await call("owner", `/insights/ai-agent?branch=${branch}&${PERIOD}`);
    assert.equal(res.status, 200);
    const r = res.body.report as Record<string, unknown>;
    assert.equal(r.chats, 2);
    assert.equal(r.replies, 2);
    assert.equal(r.aiOnly, 1);
    assert.equal(r.handedOver, 1);
    assert.deepEqual(r.reasons, [{ reason: "billing question", count: 1 }]);
    assert.equal(
      (r.credits as { credits: number }[]).reduce((a, b) => a + b.credits, 0),
      3,
    );
    assert.deepEqual(r.calls, { count: 1, minutes: 2 });
    assert.deepEqual(r.gaps, { count: 2, open: 2 });
    assert.deepEqual(r.questions, [{ question: "Do you have parking?", count: 2 }]);
    assert.equal(r.bookings, 1);
  });

  it("campaigns report", async () => {
    const res = await call("owner", `/insights/campaigns?branch=${branch}&${PERIOD}`);
    assert.equal(res.status, 200);
    const t = res.body.totals as Record<string, number>;
    assert.deepEqual(
      { broadcasts: t.broadcasts, sent: t.sent, delivered: t.delivered, read: t.read, replied: t.replied },
      { broadcasts: 1, sent: 10, delivered: 9, read: 5, replied: 2 },
    );
  });

  it("branches lists only the branches they may see", async () => {
    const owner = await call("owner", `/insights/branches?${PERIOD}`);
    assert.deepEqual(
      (owner.body.branches as { name: string }[]).map((b) => b.name),
      ["JBR", "Marina"],
    );
    const manager = await call("manager", `/insights/branches?${PERIOD}`);
    assert.deepEqual(
      (manager.body.branches as { name: string }[]).map((b) => b.name),
      ["Marina"],
    );
  });

  it("refuses people without Insights, and branches they don't work in", async () => {
    assert.equal((await call("viewer", `/insights/overview?branch=${branch}&${PERIOD}`)).status, 403);
    assert.equal((await call("viewer", `/today/digest?branch=${branch}`)).status, 403);
    assert.equal((await call("manager", `/insights/overview?branch=${other}&${PERIOD}`)).status, 403);
    assert.equal(
      (await call("owner", `/insights/overview?branch=${branch}&from=2026-11-09&to=2026-11-01`)).status,
      422,
    );
  });

  it("Today: who's waiting, what Mira is handling", async () => {
    const res = await call("viewer", `/today?branch=${branch}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const waiting = res.body.waiting as { id: string; waitingSince: string }[];
    assert.deepEqual(
      waiting.map((w) => w.id),
      [conv.waitingNow],
    );
    assert.ok(waiting[0]?.waitingSince);
    assert.deepEqual(
      (res.body.handling as { id: string; agentName: string }[]).map((h) => [h.id, h.agentName]),
      [[conv.miraNow, "Mira"]],
    );
    assert.equal(res.body.canSeeReports, false);
    const digest = await call("owner", `/today/digest?branch=${branch}&period=week`);
    assert.equal(digest.status, 200);
  });
});
