import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { readRelayUnsubscribeToken } from "@relay/core/unsubscribe";
import { createDb, eq, inArray, schema } from "@relay/db";
import { createEmailSender, type EmailData, type EmailKind, renderEmail } from "@relay/email";
import { createFirstDayEmails } from "../src/agent/first-day-emails";

/*
 * The two emails after a business's first day, on the local drill database. Nothing is sent: the outbox is
 * a list. The business is in Dubai (UTC+4) and open 9:00 to 18:00. The clock is set far ahead, so nothing
 * else in the database is ever due.
 */
const DB = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
// The email sender reads its settings from the environment.
process.env.DATABASE_URL = DB;
process.env.REDIS_URL ??= "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "first-day-test-secret-of-32-letters!";
const { db, sql: pg } = createDb(DB);
const T = Date.now().toString(36);
const org = `org_fe${T}`;
const branch = `br_fe${T}`;
const quiet = `br_fq${T}`;
const channel = `ch_fe${T}`;
const agentId = `agt_fe${T}`;
const SECRET = "first-day-test-secret-of-32-letters!";
const S = schema.startMilestone;
const people = { owner: `usr_fo${T}`, second: `usr_fs${T}`, member: `usr_fm${T}`, fake: `usr_ff${T}` };

type Sent = { kind: EmailKind; to: string; data: Record<string, unknown> };
let sent: Sent[] = [];
let broken = false;
const sweep = createFirstDayEmails({
  db,
  outbox: {
    queueEmail: async (kind, to, data) => {
      if (broken) throw new Error("Redis is down");
      sent.push({ kind, to, data: data as never });
      return "eml_1";
    },
  },
  webUrl: "https://relay.example",
  secret: SECRET,
});
const at = (s: string) => new Date(`2031-03-${s}:00Z`);
/** The 11th at 9:00 in Dubai: the morning after the first day. */
const MORNING = at("11T05:00");

let n = 0;
async function chat(name = "Omar", where = branch) {
  const id = `${T}_${++n}`;
  await db.insert(schema.contact).values({ id: `ct_${id}`, organizationId: org, branchId: where, name });
  await db.insert(schema.contactIdentity).values({
    id: `cid_${id}`,
    organizationId: org,
    contactId: `ct_${id}`,
    branchId: where,
    channelType: "whatsapp",
    scope: "waba",
    externalId: id,
  });
  await db.insert(schema.conversation).values({
    id: `conv_${id}`,
    organizationId: org,
    branchId: where,
    channelAccountId: channel,
    kind: "direct",
    contactId: `ct_${id}`,
    contactIdentityId: `cid_${id}`,
    status: "open",
  });
  return `conv_${id}`;
}
const says = (conversationId: string, sentAt: Date, set: Partial<typeof schema.message.$inferInsert> = {}) =>
  db.insert(schema.message).values({
    id: `msg_${T}_${++n}`,
    organizationId: org,
    conversationId,
    channelAccountId: channel,
    direction: "outbound",
    senderType: "ai_agent",
    type: "text",
    content: { type: "text", text: "AED 300", aiAgentId: agentId },
    status: "delivered",
    sentAt,
    ...set,
  });
const handsOver = (c: string, when: Date) =>
  says(c, when, { type: "note", content: { type: "text", text: "x", handoff: { reason: "asked" } } });
const gap = (conversationId: string, question: string, createdAt: Date, set = {}) =>
  db.insert(schema.aiGap).values({
    id: `gap_${T}_${++n}`,
    organizationId: org,
    branchId: branch,
    agentId,
    conversationId,
    stepKey: `s_${T}_${n}`,
    question,
    createdAt,
    ...set,
  });
const step = (name: typeof S.$inferInsert.step, when: Date) =>
  db.insert(S).values({ organizationId: org, step: name, at: when });
const joined = (when: Date) =>
  db.update(schema.organization).set({ createdAt: when }).where(eq(schema.organization.id, org));
const connect = (status: "active" | "disconnected") =>
  db
    .update(schema.channelAccount)
    .set({ status, createdAt: at("01T00:00") })
    .where(eq(schema.channelAccount.id, channel));
const agentIs = (status: "draft" | "testing" | "live" | "paused") =>
  db.update(schema.aiAgent).set({ status }).where(eq(schema.aiAgent.id, agentId));
const mail = <K extends EmailKind>(kind: K) =>
  sent.filter((s) => s.kind === kind) as unknown as { to: string; data: EmailData[K] }[];

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Lumen & Sons", slug: org, createdAt: at("10T06:00") });
  for (const [who, id] of Object.entries(people)) {
    await db.insert(schema.user).values({
      id,
      name: who,
      email: who === "fake" ? `${T}@lumen.test` : `${who}.${T}@first-day-drill.com`,
      emailVerified: true,
    });
    await db.insert(schema.member).values({
      id: `mem_${id}`,
      organizationId: org,
      userId: id,
      role: who === "member" ? "member" : who === "second" ? "member,owner" : "owner",
      createdAt: new Date(),
    });
  }
  for (const id of [branch, quiet])
    await db
      .insert(schema.branch)
      .values({ id, organizationId: org, name: id, slug: id, timezone: "Asia/Dubai" });
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_fe${T}`,
    displayName: "Lumen",
    credentials: "test",
    status: "active",
    branchId: branch,
  });
  await db.insert(schema.aiAgent).values({
    id: agentId,
    organizationId: org,
    branchId: branch,
    name: "Mira",
    handoff: { when: "", assignToUserId: null, message: "" },
  });
  await db.insert(schema.bookingSetting).values({
    branchId: branch,
    organizationId: org,
    hours: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: "09:00", to: "18:00" })),
    reminders: [],
  });
});
beforeEach(async () => {
  sent = [];
  broken = false;
  await db.delete(S).where(eq(S.organizationId, org));
  await db.delete(schema.firstDayEmail).where(eq(schema.firstDayEmail.organizationId, org));
  await db.delete(schema.emailOptOut).where(inArray(schema.emailOptOut.userId, Object.values(people)));
  await db.delete(schema.contact).where(eq(schema.contact.organizationId, org));
  await db.delete(schema.conversation).where(eq(schema.conversation.organizationId, org));
  await db.delete(schema.aiGap).where(eq(schema.aiGap.organizationId, org));
  await db.delete(schema.learnRun).where(eq(schema.learnRun.organizationId, org));
  await joined(at("10T06:00"));
  await connect("active");
  await agentIs("live");
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.delete(schema.user).where(inArray(schema.user.id, Object.values(people)));
  await pg.end();
});

describe("the morning after her first day", () => {
  async function firstDay() {
    await step("live", at("10T08:00"));
    await step("first_customer", at("10T09:00"));
    const [a, b, c, tester] = [await chat(), await chat("Layla"), await chat(), await chat()];
    await says(tester, at("10T07:00")); // Before she went live: her tester.
    await says(a, at("10T09:00")); // 13:00, open
    await says(a, at("10T17:00")); // 21:00, closed: the same chat
    await says(b, at("10T19:30")); // 23:30, closed
    await handsOver(b, at("10T19:31"));
    await says(c, at("10T10:00"));
    await says(c, at("10T10:01"), { status: "failed" });
    await says(await chat(), at("10T21:00")); // 01:00 the next day
    await says(await chat(), at("10T10:00"), { senderType: "user" }); // a teammate
    await gap(a, "Is there parking?", at("10T09:01"));
    await gap(b, "is there parking?", at("10T19:30"));
    await gap(b, "Can Layla pay from +971 50 123 4567 or layla@home.com?", at("10T19:30"));
    await gap(c, "Already answered", at("10T10:00"), { resolvedAt: new Date() });
    return { a, b, c };
  }

  it("tells every owner what she did for customers, once", async () => {
    await firstDay();
    assert.deepEqual(await sweep(MORNING), { mornings: 2, reminders: 0 });
    const got = mail("first-morning");
    assert.deepEqual(
      got.map((g) => g.to.split(".")[0]).sort(),
      ["owner", "second"],
      "owners only, and nobody's address is skipped",
    );
    const d = got[0]?.data;
    assert.ok(d);
    assert.equal(d.chats, 3);
    assert.equal(d.afterClosing, 2);
    assert.equal(d.handedOver, 1);
    assert.equal(d.bookings, 0);
    assert.equal(d.questionCount, 2, "the same question is one question");
    assert.ok(d.questions.some((q) => /parking/i.test(q)));
    assert.ok(!/Layla|123|home\.com/i.test(d.questions.join(" ")), d.questions.join(" "));
    assert.equal(d.agentName, "Mira");
    assert.deepEqual(await sweep(at("11T05:15")), { mornings: 0, reminders: 0 }, "never twice");
    assert.equal(sent.length, 2);
  });

  it("waits for the morning, and says nothing when there is nothing to say", async () => {
    await step("live", at("10T08:00"));
    await step("first_customer", at("10T09:00"));
    assert.equal((await sweep(at("10T20:30"))).mornings, 0, "night");
    assert.equal((await sweep(MORNING)).mornings, 0, "no answers in the books");
    await says(await chat(), at("10T09:00"));
    assert.equal((await sweep(at("12T05:00"))).mornings, 0, "a day late is too late");
    assert.equal((await sweep(MORNING)).mornings, 2);
  });

  it("leaves out after closing when nobody told us the hours", async () => {
    await step("first_customer", at("10T09:00"));
    await says(await chat("Omar", quiet), at("10T19:00"));
    await sweep(MORNING);
    assert.equal(mail("first-morning")[0]?.data.chats, 1);
    assert.equal(mail("first-morning")[0]?.data.afterClosing, null);
  });

  it("respects who unsubscribed, and tries again when it couldn't be queued", async () => {
    await firstDay();
    await db.insert(schema.emailOptOut).values({ userId: people.second });
    broken = true;
    assert.equal((await sweep(MORNING)).mornings, 0);
    broken = false;
    assert.equal((await sweep(MORNING)).mornings, 1);
    assert.match(sent[0]?.to ?? "", /^owner/);
    const url = String(sent[0]?.data.unsubscribeUrl);
    assert.equal(readRelayUnsubscribeToken(SECRET, url.split("/u/")[1] ?? ""), people.owner);
  });
});

describe("the one reminder", () => {
  const NEXT_DAY = at("11T07:00"); // 11:00 in Dubai

  it("names the next step by where they stopped", async () => {
    await agentIs("draft");
    await connect("disconnected");
    assert.deepEqual(await sweep(at("10T12:00")), { mornings: 0, reminders: 0 }, "the same day");
    assert.equal((await sweep(NEXT_DAY)).reminders, 2);
    assert.equal(mail("finish-setup")[0]?.data.stage, "learn");
    assert.equal((await sweep(at("12T07:00"))).reminders, 0, "one, ever");
  });

  it("says what she already knows, only from what was read", async () => {
    await agentIs("draft");
    await connect("disconnected");
    await step("learned", at("10T06:05"));
    await db.insert(schema.learnRun).values({
      id: `lrn_${T}`,
      organizationId: org,
      branchId: branch,
      agentId,
      kind: "website",
      status: "ready",
      items: [],
      facts: {
        sells: "service",
        services: [{ name: "Cleaning" }, { name: "Whitening" }],
        hours: [{ day: 1, from: "09:00", to: "18:00" }],
        address: null,
      } as never,
    });
    await sweep(NEXT_DAY);
    const d = mail("finish-setup")[0]?.data;
    assert.equal(d?.stage, "connect");
    assert.deepEqual(d?.knows, ["2 of your services", "your opening hours"]);
    assert.equal(d?.url, "https://relay.example/settings/channels");
  });

  it("leaves a business alone that has a chat on its website: the reminder is about WhatsApp", async () => {
    await agentIs("draft");
    await connect("disconnected");
    await step("learned", at("10T06:05"));
    await db.insert(schema.channelAccount).values({
      id: `ch_web${T}`,
      organizationId: org,
      branchId: branch,
      type: "webchat",
      provider: "relay",
      externalId: `web_${T}`,
      displayName: "Website",
      credentials: "none",
      createdAt: at("10T06:10"),
    });
    assert.equal((await sweep(NEXT_DAY)).reminders, 0);
    await db.delete(schema.channelAccount).where(eq(schema.channelAccount.id, `ch_web${T}`));
  });

  it("leaves businesses alone that are live, paused, busy or long here", async () => {
    await step("learned", at("10T06:05"));
    assert.equal((await sweep(NEXT_DAY)).reminders, 0, "live");
    await agentIs("paused");
    assert.equal((await sweep(NEXT_DAY)).reminders, 0, "paused");
    await agentIs("testing");
    await step("tested", at("10T20:00"));
    assert.equal((await sweep(NEXT_DAY)).reminders, 0, "busy last night");
    await joined(new Date("2031-01-01T00:00:00Z"));
    assert.equal((await sweep(at("12T07:00"))).reminders, 0, "joined long ago");
    await joined(at("10T06:00"));
    assert.equal((await sweep(at("12T07:00"))).reminders, 2);
    assert.equal(mail("finish-setup")[0]?.data.stage, "choose");
  });
});

describe("the emails themselves", () => {
  it("read well for one and for many, escape names, and carry the unsubscribe link", async () => {
    const base = {
      agentName: "Mira",
      organizationName: "Lumen <b>& Sons",
      chats: 14,
      afterClosing: 9 as number | null,
      bookings: 1,
      handedOver: 0,
      questions: ["Is there parking?"],
      questionCount: 1,
      yesterdayUrl: "https://relay.example/today?view=yesterday",
      improveUrl: "https://relay.example/agents?view=improve",
      unsubscribeUrl: "https://relay.example/u/abc",
    };
    const subject = async (set: Partial<typeof base>) =>
      (await renderEmail("first-morning", { ...base, ...set })).subject;
    assert.equal(await subject({}), "Mira answered 14 chats yesterday, 9 after closing");
    assert.equal(
      await subject({ chats: 1, afterClosing: 1 }),
      "Mira answered 1 chat yesterday after closing",
    );
    assert.equal(await subject({ afterClosing: 0 }), "Mira answered 14 chats yesterday");
    assert.equal(await subject({ afterClosing: null }), "Mira answered 14 chats yesterday");
    const full = await renderEmail("first-morning", base);
    assert.ok(full.html.includes("https://relay.example/u/abc") && !full.html.includes("<b>&"));
    assert.match(full.text, /parking/);
    const none = await renderEmail("first-morning", { ...base, questions: [], questionCount: 0 });
    assert.match(none.text, /found an answer to every question/);
    for (const stage of ["learn", "connect", "test", "choose"] as const) {
      const r = await renderEmail("finish-setup", {
        stage,
        agentName: "Mira",
        organizationName: "Lumen",
        knows: ["12 of your services", "your opening hours"],
        url: "https://relay.example/start",
        unsubscribeUrl: "https://relay.example/u/abc",
      });
      assert.ok(r.subject.includes("Mira") && r.text.includes("https://relay.example/start"), stage);
      assert.ok(!/undefined|null/.test(r.text), r.text);
    }
  });

  it("give mail apps their own Unsubscribe button, and account emails none", async () => {
    const got: { headers?: Record<string, string> }[] = [];
    const send = createEmailSender({
      db,
      provider: {
        name: "fake",
        send: async (m) => {
          got.push(m);
          return { id: "1" };
        },
      },
    });
    const job = (kind: EmailKind, data: object) =>
      send({ data: { logId: "none", kind, to: "a@b.c", data }, attemptsMade: 0, opts: {} } as never);
    await job("finish-setup", {
      stage: "learn",
      agentName: "Mira",
      organizationName: "Lumen",
      knows: [],
      url: "https://relay.example/start",
      unsubscribeUrl: "https://relay.example/u/abc",
    });
    await job("verify-code", { code: "123456", purpose: "sign-up", expiresInMinutes: 10 });
    assert.deepEqual(got[0]?.headers, {
      "List-Unsubscribe": "<https://relay.example/u/abc>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    assert.equal(got[1]?.headers, undefined);
  });
});
