import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { type ModelCaller, type ModelResponse, toolNames } from "@relay/agent";
import { testCodeIn, testMessage, whatsappLink } from "@relay/core/agent-test";
import { agentWorkflow } from "@relay/core/agents";
import { emptyDefinition, type InboundEventPayload, starters } from "@relay/core/automations";
import { defaultBookingSettings, isOpenAt } from "@relay/core/bookings";
import { and, asc, createDb, eq, ne, saveBookingSettings, schema } from "@relay/db";
import { createAutomations } from "../src/automations/runtime";

/*
 * Who the agent answers, on the local drill database with a scripted model and nothing sent: while it's
 * being tested only its testers (someone becomes one with the code), going live leaves no trace of the
 * test behind, and "only when we're closed" follows the opening hours.
 */
const DB = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(DB);
const T = `w${Date.now().toString(36)}`;
const org = `org_${T}`;
const branch = `br_${T}`;
const channel = `ch_${T}`;
const agentId = `agt_${T}`;
const personId = `usr_${T}`;
const CODE = "482913";
const A = schema.aiAgent;

const answer = (partial: Partial<ModelResponse>): ModelResponse => ({
  text: "",
  toolCalls: [],
  usage: { inputTokens: 10, cachedTokens: 0, outputTokens: 5 },
  model: "gpt-5.4-mini",
  latencyMs: 1,
  messages: [{ role: "assistant", content: "x" }],
  ...partial,
});
const brain: ModelCaller = async (req) => {
  const said = String(
    (req.messages as { role: string; content: unknown }[]).filter((m) => m.role === "user").at(-1)?.content,
  );
  return said.includes("person")
    ? answer({
        toolCalls: [
          {
            id: "1",
            name: toolNames.handoff,
            input: { reason: "Asked for a person", summary: "Wants a person" },
          },
        ],
      })
    : answer({ text: `You said: ${said}` });
};
const automations = createAutomations({
  db,
  redis: { publish: async () => 0 },
  outbox: { add: async () => {} } as never,
  outboxJobOptions: {},
  databaseUrl: DB,
  listenUrl: DB,
  canType: () => false,
  ai: { callModel: brain, embed: null },
});
const worker = automations.worker();

let seq = 0;
type Chat = { contactId: string; conversationId: string };
async function newChat(set: Partial<typeof schema.conversation.$inferInsert> = {}): Promise<Chat> {
  const n = `${T}_${++seq}`;
  const chat = { contactId: `ct_${n}`, conversationId: `conv_${n}` };
  await db
    .insert(schema.contact)
    .values({ id: chat.contactId, organizationId: org, branchId: branch, name: `P${seq}` });
  await db.insert(schema.contactIdentity).values({
    id: `cid_${n}`,
    organizationId: org,
    contactId: chat.contactId,
    branchId: branch,
    channelType: "whatsapp",
    scope: "waba",
    externalId: n,
  });
  await db.insert(schema.conversation).values({
    id: chat.conversationId,
    organizationId: org,
    branchId: branch,
    channelAccountId: channel,
    kind: "direct",
    contactId: chat.contactId,
    contactIdentityId: `cid_${n}`,
    status: "open",
    windowExpiresAt: new Date(Date.now() + 86_400_000),
    ...set,
  });
  return chat;
}
async function says(chat: Chat, text: string, set: Partial<InboundEventPayload> = {}) {
  const messageId = `msg_${T}_${++seq}`;
  await db.transaction(async (tx) => {
    await tx.insert(schema.message).values({
      id: messageId,
      organizationId: org,
      conversationId: chat.conversationId,
      channelAccountId: channel,
      direction: "inbound",
      senderType: "contact",
      type: "text",
      content: { type: "text", text },
      status: "received",
      sentAt: new Date(),
    });
    await automations.onInbound(tx as never, {
      messageId,
      organizationId: org,
      branchId: branch,
      channelAccountId: channel,
      ...chat,
      type: "text",
      text,
      reply: null,
      adId: null,
      optOut: null,
      ...set,
    } satisfies InboundEventPayload);
  });
  return messageId;
}
/** What the router decided about a message. */
const routed = (messageId: string) =>
  until("the message to be routed", async () => {
    const m = schema.message;
    const [row] = await db.select({ c: m.conversationId }).from(m).where(eq(m.id, messageId));
    const runs = await automations.kairos.listRuns({
      workflow: "relay.route",
      labels: { conversationId: row?.c ?? "" },
      limit: 20,
    });
    const run = runs.find(
      (r) => (r.input as { event?: { messageId: string } }).event?.messageId === messageId,
    );
    return run?.status === "completed" ? (run.output as { action: string; reason?: string }) : null;
  });
const heard = (chat: Chat) =>
  db
    .select({ content: schema.message.content })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.conversationId, chat.conversationId),
        eq(schema.message.direction, "outbound"),
        ne(schema.message.type, "note"),
      ),
    )
    .orderBy(asc(schema.message.createdAt))
    .then((rows) => rows.map((r) => String((r.content as { text?: string }).text)));
async function until<V>(
  what: string,
  fn: () => Promise<V | null | undefined | false>,
  ms = 20_000,
): Promise<V> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as V;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 80));
  }
}
const lastRun = async (chat: Chat) =>
  (
    await automations.kairos.listRuns({
      workflow: agentWorkflow.name,
      labels: { conversationId: chat.conversationId },
      limit: 1,
    })
  )[0];
const agentOf = (run: { input: unknown } | undefined) =>
  (run?.input as { agentId?: string } | undefined)?.agentId;
const set = (values: Partial<typeof A.$inferInsert>) => db.update(A).set(values).where(eq(A.id, agentId));
const steps = () =>
  db.select().from(schema.startMilestone).where(eq(schema.startMilestone.organizationId, org));
async function tester() {
  const chat = await newChat();
  await says(chat, testMessage("Mira", CODE));
  await until("the welcome", async () => (await heard(chat)).length === 1);
  return chat;
}

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Lumen", slug: org, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "growth" });
  await db.insert(schema.user).values({
    id: personId,
    name: "Sara",
    email: `${T}@testing.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db
    .insert(schema.branch)
    .values({ id: branch, organizationId: org, name: "Main", slug: "main", timezone: "Asia/Dubai" });
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_${T}`,
    displayName: "Lumen",
    credentials: "test",
    status: "active",
    branchId: branch,
  });
  await db.insert(A).values({
    id: agentId,
    organizationId: org,
    branchId: branch,
    role: "Front desk",
    instructions: "Help.",
    handoff: { when: "", assignToUserId: personId, message: "Passing you on." },
  });
  await automations.startWorker(worker);
});
beforeEach(async () => {
  await db.delete(schema.agentTester).where(eq(schema.agentTester.agentId, agentId));
  await db.delete(schema.startMilestone).where(eq(schema.startMilestone.organizationId, org));
  await set({
    status: "testing",
    answerUnclaimed: false,
    afterHours: false,
    hours: null,
    testCode: CODE,
    testCodeExpiresAt: new Date(Date.now() + 3_600_000),
  });
});
after(async () => {
  await automations.kairos.close();
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.delete(schema.user).where(eq(schema.user.id, personId));
  await pg.end();
});

describe("the ready message", () => {
  it("carries the code there and back", () => {
    const text = testMessage("Mira", CODE);
    assert.equal(testCodeIn(text), CODE);
    assert.equal(testCodeIn("hello my CODE is: 123456 thanks"), "123456");
    for (const t of ["code is 12345", "code is 1234567", "my order is 482913", ""])
      assert.equal(testCodeIn(t), null);
    const link = new URL(whatsappLink("+971 4 123 4567", text));
    assert.equal(link.pathname, "/97141234567");
    assert.equal(link.searchParams.get("text"), text);
  });
});

describe("while she's being tested", () => {
  it("answers whoever sent the code, and no customer", async () => {
    const customer = await newChat();
    assert.deepEqual(await routed(await says(customer, "how much is cleaning?")), {
      action: "none",
      reason: "no_agent",
    });
    const me = await tester();
    assert.match((await heard(me))[0] ?? "", /You're testing me now/);
    await says(me, "how much is cleaning?");
    await until("her answer", async () => (await heard(me)).length === 2);
    assert.equal((await heard(me))[1], "You said: how much is cleaning?");
    assert.deepEqual(await heard(customer), []);
    // It was a test, not the first customer.
    assert.deepEqual(await steps(), []);
  });

  it("takes no wrong or old code, and says nothing to who sent it", async () => {
    const wrong = await newChat();
    assert.equal((await routed(await says(wrong, testMessage("Mira", "111111")))).action, "none");
    await set({ testCodeExpiresAt: new Date(Date.now() - 1000) });
    const late = await newChat();
    assert.equal((await routed(await says(late, testMessage("Mira", CODE)))).action, "none");
    assert.deepEqual([await heard(wrong), await heard(late)], [[], []]);
  });

  it("goes on answering after a hand-over, and gives the test to nobody", async () => {
    const me = await tester();
    await says(me, "I want a person");
    await until("the hand-over", async () => (await lastRun(me))?.status === "completed");
    const [chat] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, me.conversationId));
    assert.equal(chat?.assignedUserId, null);
    await says(me, "and now?");
    await until("an answer again", async () => (await heard(me)).at(-1) === "You said: and now?");
  });

  it("stops at once when the test is stopped", async () => {
    const me = await tester();
    await until("waiting", async () => (await lastRun(me))?.status === "waiting");
    await set({ status: "draft", testCode: null });
    await says(me, "still there?");
    await until("the run to end", async () => (await lastRun(me))?.status === "completed");
    assert.equal((await heard(me)).length, 1);
    assert.equal((await routed(await says(me, "hello?"))).action, "none");
  });

  it("an automation comes first and can hand the tester to her, but not a customer", async () => {
    const def = emptyDefinition({
      type: "message_received",
      mode: "keyword",
      keywords: ["menu"],
      match: "exact",
    });
    def.rules = { ...def.rules, skipIfAssigned: false };
    def.nodes = [{ id: "hand", type: "hand_to_ai", version: 1, config: { agentId, greeting: "" } }];
    def.edges = [{ id: "e1", source: "trigger", sourceHandle: "next", target: "hand" }];
    const version = { id: `autv_${T}`, automationId: `aut_${T}` };
    await db.insert(schema.automation).values({
      id: version.automationId,
      organizationId: org,
      branchId: branch,
      name: "Menu",
      channelAccountId: channel,
      status: "live",
      draft: def,
      liveVersionId: version.id,
      triggerType: "message_received",
    });
    await db
      .insert(schema.automationVersion)
      .values({ ...version, organizationId: org, number: 1, definition: def, checksum: "test" });
    try {
      const me = await tester();
      await says(me, "I want a person");
      await until("free again", async () => (await lastRun(me))?.status === "completed");
      await says(me, "menu");
      await until("her answer", async () => (await heard(me)).at(-1) === "You said: menu");
      const customer = await newChat();
      await says(customer, "menu");
      await until("the note", async () =>
        (
          await db
            .select()
            .from(schema.message)
            .where(eq(schema.message.conversationId, customer.conversationId))
        ).some((m) => m.type === "note"),
      );
      assert.deepEqual(await heard(customer), []);
    } finally {
      await db.delete(schema.automation).where(eq(schema.automation.id, version.automationId));
    }
  });
});

describe("after going live", () => {
  it("the test leaves nothing behind that keeps her silent", async () => {
    const me = await tester();
    await says(me, "I want a person");
    await until("the hand-over", async () => (await lastRun(me))?.status === "completed");
    await set({ status: "live", answerUnclaimed: true, testCode: null });
    await says(me, "price?");
    await until("an answer", async () => (await heard(me)).at(-1) === "You said: price?");
    const customer = await newChat();
    await says(customer, "hi");
    await until("the customer's answer", async () => (await heard(customer)).length === 1);
    // Known at once, not when the chat ends a day later.
    await until("the good news", async () => (await steps()).some((s) => s.step === "first_customer"));
    // The usual rules are back: after a real hand-over she leaves the chat to the team.
    await says(customer, "a person please");
    await until("handed over", async () => (await lastRun(customer))?.status === "completed");
    const after = await routed(await says(customer, "hello?"));
    assert.equal(after.action, "none");
  });

  it("a second agent being tested takes its tester's chat from the live one", async () => {
    const other = `agt_o${T}`;
    await db.insert(A).values({
      id: other,
      organizationId: org,
      branchId: branch,
      name: "Leo",
      role: "Sales",
      handoff: { when: "", assignToUserId: null, message: "" },
      status: "live",
      answerUnclaimed: true,
    });
    try {
      const me = await tester();
      await until("waiting", async () => (await lastRun(me))?.status === "waiting");
      assert.equal(agentOf(await lastRun(me)), agentId);
      const customer = await newChat();
      await says(customer, "hi");
      await until("Leo", async () => (await heard(customer)).length === 1);
      assert.equal(agentOf(await lastRun(customer)), other);
    } finally {
      await db.delete(A).where(eq(A.id, other));
    }
  });
});

describe("only when we're closed", () => {
  const zone = "Asia/Dubai";
  it("knows open from closed, holidays and midnight included", () => {
    const s = {
      timezone: zone,
      closedDates: ["2026-12-25"],
      hours: [
        { day: 4, from: "09:00", to: "13:00" },
        { day: 4, from: "16:00", to: "00:00" },
        { day: 5, from: "09:00", to: "18:00" },
      ],
    };
    // Thursday 24 December 2026, Dubai time (UTC+4).
    const at = (hm: string, date = "2026-12-24") => isOpenAt(s, new Date(`${date}T${hm}:00+04:00`));
    assert.deepEqual(
      [at("08:59"), at("09:00"), at("12:59"), at("14:00"), at("16:00"), at("23:59")],
      [false, true, true, false, true, true],
    );
    assert.equal(at("10:00", "2026-12-25"), false);
  });

  it("answers when closed and leaves the chat to the team when open", async () => {
    await set({ status: "live", answerUnclaimed: true, afterHours: true, testCode: null });
    const always = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: "00:00", to: "00:00" }));
    await saveBookingSettings(db, org, branch, { ...defaultBookingSettings, hours: always });
    const day = await newChat();
    assert.deepEqual(await routed(await says(day, "hi")), { action: "none", reason: "business_open" });
    await saveBookingSettings(db, org, branch, { ...defaultBookingSettings, hours: [] });
    const night = await newChat();
    await says(night, "hi");
    await until("an answer", async () => (await heard(night)).length === 1);
  });
});

describe("people from an ad, with the ready-made automation switched on", () => {
  it("get the business's own services to pick from, and then the agent answers", async () => {
    await set({ status: "live", answerUnclaimed: true });
    const draft = starters
      .find((s) => s.id === "ad_lead")
      ?.build({
        timezone: "Asia/Dubai",
        business: {
          name: "Lumen",
          sells: "service",
          offers: ["Teeth cleaning", "Invisalign", "Whitening"],
          agentId,
        },
      });
    assert.ok(draft);
    const id = `aut_ad${T}`;
    await db.insert(schema.automation).values({
      id,
      organizationId: org,
      branchId: branch,
      channelAccountId: channel,
      name: "Ads",
      status: "live",
      draft,
      liveVersionId: `ver_ad${T}`,
      triggerType: "ad_click",
      priority: 40,
      publishedAt: new Date(),
    });
    await db.insert(schema.automationVersion).values({
      id: `ver_ad${T}`,
      automationId: id,
      organizationId: org,
      number: 1,
      definition: draft,
      checksum: "x",
    });
    try {
      const chat = await newChat();
      await says(chat, "Can I get more info on this?", { adId: "ad_1" });
      const sent = await until("the question", async () => {
        const [m] = await db
          .select({ content: schema.message.content })
          .from(schema.message)
          .where(
            and(
              eq(schema.message.conversationId, chat.conversationId),
              eq(schema.message.direction, "outbound"),
            ),
          );
        return m && JSON.stringify(m.content);
      });
      for (const s of ["message to Lumen", "Teeth cleaning", "Something else"])
        assert.ok(sent.includes(s), s);
      await says(chat, "Whitening");
      await until("the agent", async () => (await heard(chat)).some((t) => t === "You said: Whitening"));
      assert.equal(agentOf(await lastRun(chat)), agentId);
    } finally {
      await db.delete(schema.automation).where(eq(schema.automation.id, id));
    }
  });
});
