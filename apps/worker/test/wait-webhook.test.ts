import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { newId } from "@relay/core";
import {
  type AutomationDefinition,
  automationEvents,
  emptyDefinition,
  type WaitWebhookConfig,
  type WebhookAnsweredPayload,
} from "@relay/core/automations";
import { answerScope, matchScope, readAnswerLink } from "@relay/core/webhook-answer";
import { createDb, eq, schema, sql } from "@relay/db";
import { createAutomations } from "../src/automations/runtime";

/*
 * "Wait for a webhook" in real runs, on the local drill database with a small fake payment system: the
 * customer's own link reaches it, the answer wakes that customer's run, an early one counts, nothing
 * coming takes its own way, and a restart in the middle loses nothing. Receiving is tested in the API.
 */
const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
assert.match(URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");
const { db, sql: pg } = createDb(URL);
const secretKey = Buffer.alloc(32, 7).toString("base64");
const T = `ww${Date.now().toString(36)}`;
const [org, branch, channel] = [`org_${T}`, `br_${T}`, `ch_${T}`];

/** What the payment system was sent, by the customer's phone. */
const asked = new Map<string, { back: string; order: string }>();
/** Called by the payment system while Relay still waits for its answer. */
let quick: ((back: string) => Promise<unknown>) | null = null;
let orders = 1000;
const shop = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => {
    body += d;
  });
  req.on("end", async () => {
    const { phone, back } = JSON.parse(body) as { phone: string; back: string };
    const order = `ORD-${++orders}`;
    asked.set(phone, { back, order });
    await quick?.(back);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ order: { id: order } }));
  });
});
await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
const at = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;

const make = () =>
  createAutomations({
    db,
    redis: { publish: async () => 0 },
    outbox: { add: async () => 0 } as never,
    outboxJobOptions: {},
    databaseUrl: URL,
    listenUrl: URL,
    linkBase: "https://relay.example",
    canType: () => false,
    apiCalls: { secretKey, allowPrivate: true },
  });
const automations = make();
let worker = automations.worker();

async function until<X>(what: string, fn: () => Promise<X | null | undefined | false>, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as X;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

const say = (id: string, text: string) => ({
  id,
  type: "send_message",
  version: 1,
  config: { text, media: null },
});
/** Orders a payment link, waits for the payment, and says how it went. */
async function publish(wait: Partial<WaitWebhookConfig>, change?: (d: AutomationDefinition) => void) {
  const def = emptyDefinition({ type: "run_from_chat" });
  def.rules = { ...def.rules, typing: false };
  def.nodes = [
    {
      id: "api",
      type: "call_api",
      version: 1,
      config: {
        method: "POST",
        url: `${at}/pay`,
        bodyType: "json",
        body: '{"phone":"{{contact.phone}}","back":"{{callback.payment}}"}',
        saveAs: "order",
        pick: [{ name: "id", path: "order.id" }],
      },
    },
    {
      id: "wait",
      type: "wait_webhook",
      version: 1,
      config: {
        saveAs: "payment",
        timeoutMinutes: 60,
        pick: [{ name: "status", path: "status" }],
        ...wait,
      },
    },
    say("ok", "{{contact.name}}: {{values.payment.status|no status}} for {{values.order.id}}"),
    say("none", "Still waiting for your payment."),
  ];
  def.edges = [
    { id: "1", source: "trigger", sourceHandle: "next", target: "api" },
    { id: "2", source: "api", sourceHandle: "next", target: "wait" },
    { id: "3", source: "wait", sourceHandle: "arrived", target: "ok" },
    { id: "4", source: "wait", sourceHandle: "none", target: "none" },
  ];
  change?.(def);
  const [id, versionId] = [newId("automation"), newId("automationVersion")];
  await db.insert(schema.automation).values({
    id,
    organizationId: org,
    branchId: branch,
    name: "Payments",
    channelAccountId: channel,
    status: "live",
    draft: def,
    liveVersionId: versionId,
    triggerType: "run_from_chat",
  });
  await db.insert(schema.automationVersion).values({
    id: versionId,
    automationId: id,
    organizationId: org,
    number: 1,
    definition: def,
    checksum: "test",
  });
  return { id, versionId, def };
}

let people = 0;
/** Runs it for a new customer. */
async function start(a: Awaited<ReturnType<typeof publish>>, name: string) {
  const n = ++people;
  const phone = `97155${String(n).padStart(7, "0")}`;
  const contactId = `ct_${T}_${n}`;
  const base = { organizationId: org, branchId: branch };
  await db.insert(schema.contact).values({ id: contactId, ...base, name, phone });
  await db.insert(schema.contactIdentity).values({
    id: `cid_${T}_${n}`,
    ...base,
    contactId,
    channelType: "whatsapp",
    scope: "waba",
    externalId: phone,
  });
  const [conversation] = await db
    .insert(schema.conversation)
    .values({
      id: `conv_${T}_${n}`,
      ...base,
      channelAccountId: channel,
      kind: "direct",
      contactId,
      contactIdentityId: `cid_${T}_${n}`,
      status: "open",
      windowExpiresAt: new Date(Date.now() + 86_400_000),
    })
    .returning();
  assert.ok(conversation);
  const runId = await automations.startRun({
    def: a.def,
    versionId: a.versionId,
    automationId: a.id,
    conversation,
    contactId,
    idempotencyKey: `test:${contactId}`,
    trigger: { kind: "manual" },
  });
  assert.ok(runId);
  return { runId, contactId, phone, conversationId: conversation.id };
}
type Person = Awaited<ReturnType<typeof start>>;

const waiting = (p: Person) =>
  until("the run to wait", async () => {
    const r = await automations.kairos.getRun(p.runId);
    return r?.run.status === "waiting" ? r : null;
  });
const ended = (p: Person) =>
  until("the run to end", async () => {
    const r = await automations.kairos.getRun(p.runId);
    return r && ["completed", "failed", "cancelled"].includes(r.run.status) ? r : null;
  });
const said = async (p: Person) =>
  (
    await db
      .select({ content: schema.message.content })
      .from(schema.message)
      .where(eq(schema.message.conversationId, p.conversationId))
      .orderBy(schema.message.createdAt, schema.message.id)
  ).map((m) => (m.content as { text: string }).text);

/** An answer, as the API passes it on. */
async function answer(automationId: string, scope: string | null, status: string) {
  assert.ok(scope);
  const requestId = newId("webhookRequest");
  await db.insert(schema.webhookRequest).values({
    id: requestId,
    organizationId: org,
    automationId,
    waitName: "payment",
    result: "early",
    data: { status },
  });
  const payload: WebhookAnsweredPayload = { requestId, at: new Date().toISOString(), parts: { status } };
  await automations.kairos.publish({
    tenantId: org,
    key: automationEvents.webhookAnswered,
    scope,
    payload,
    dedupeKey: `webhook:${requestId}`,
  });
  return requestId;
}
/** An answer on the link their payment system was given. */
const onLink = (automationId: string, back: string, status: string) => {
  const link = readAnswerLink(secretKey, back.split("/").at(-1) ?? "");
  assert.ok(link, back);
  return answer(automationId, answerScope(link.runId, link.name), status);
};
/** Lets the time run out. */
const timeUp = async (p: Person) => {
  await pg`update kairos.wait set deadline = now() - interval '1 second' where run_id = ${p.runId} and status = 'open'`;
  await pg`update kairos.wakeup set wake_at = now() where run_id = ${p.runId}`;
  automations.kairos.nudge();
};

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Lumen", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: T });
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
  await automations.startWorker(worker);
});
after(async () => {
  await worker.stop();
  for (const t of ["wakeup", "event", "run"])
    await pg.unsafe(`delete from kairos.${t} where tenant_id = $1`, [org]);
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  shop.closeAllConnections();
  shop.close();
  await pg.end();
  process.exit(0);
});

describe("a link for each customer", () => {
  it("wakes only the customer it was made for, with what arrived", async () => {
    const a = await publish({});
    const [asha, ravi] = await Promise.all([start(a, "Asha"), start(a, "Ravi")]);
    await Promise.all([waiting(asha), waiting(ravi)]);
    const back = asked.get(ravi.phone)?.back ?? "";
    assert.match(back, /^https:\/\/relay\.example\/webhooks\/answer\/run_[\w-]+\.payment\.[\w-]{32}$/);
    assert.notEqual(back, asked.get(asha.phone)?.back);
    const request = await onLink(a.id, back, "paid");
    await ended(ravi);
    assert.deepEqual(await said(ravi), [`Ravi: paid for ${asked.get(ravi.phone)?.order}`]);
    assert.equal((await automations.kairos.getRun(asha.runId))?.run.status, "waiting");
    assert.deepEqual(await said(asha), []);
    const [row] = await db.select().from(schema.webhookRequest).where(eq(schema.webhookRequest.id, request));
    assert.deepEqual([row?.result, row?.runId, row?.contactId], ["answered", ravi.runId, ravi.contactId]);
    // The chat is free again.
    const [chat] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.id, ravi.conversationId));
    assert.equal(chat?.automationRunId, null);
  });

  it("counts an answer that comes before the step", async () => {
    const a = await publish({});
    quick = (back) => onLink(a.id, back, "paid at once");
    const p = await start(a, "Asha");
    await ended(p);
    quick = null;
    assert.match((await said(p))[0] ?? "", /^Asha: paid at once for ORD-/);
  });

  it("takes “Nothing came” when the time is up", async () => {
    const a = await publish({});
    const p = await start(a, "Asha");
    const w = await waiting(p);
    const until_ = new Date(String((w.waits[0] as { deadline: Date }).deadline)).getTime() - Date.now();
    assert.ok(Math.abs(until_ - 3_600_000) < 60_000);
    await timeUp(p);
    await ended(p);
    assert.deepEqual(await said(p), ["Still waiting for your payment."]);
  });

  it("can go round: each answer is used once, and one that came during the reminder counts", async () => {
    const a = await publish({}, (d) => {
      d.nodes.push({
        id: "paid",
        type: "condition",
        version: 1,
        config: {
          match: "all",
          rules: [{ kind: "variable", name: "values.payment.status", op: "is", value: "paid" }],
        },
      });
      d.edges = [
        ...d.edges.filter((e) => e.id !== "3"),
        { id: "3", source: "wait", sourceHandle: "arrived", target: "paid" },
        { id: "5", source: "paid", sourceHandle: "yes", target: "ok" },
        { id: "6", source: "paid", sourceHandle: "no", target: "wait" },
        { id: "7", source: "none", sourceHandle: "next", target: "wait" },
      ];
    });
    const p = await start(a, "Asha");
    await waiting(p);
    const back = asked.get(p.phone)?.back ?? "";
    await timeUp(p);
    await until("the reminder", async () => (await said(p)).length === 1);
    await onLink(a.id, back, "pending");
    await onLink(a.id, back, "paid");
    const r = await ended(p);
    assert.equal((await said(p)).at(-1), `Asha: paid for ${asked.get(p.phone)?.order}`);
    assert.equal(r.waits.length, 3);
  });

  it("survives a restart in the middle", async () => {
    const a = await publish({});
    const p = await start(a, "Asha");
    await waiting(p);
    await worker.stop();
    await onLink(a.id, asked.get(p.phone)?.back ?? "", "paid");
    assert.deepEqual(await said(p), []);
    worker = automations.worker();
    await automations.startWorker(worker);
    await ended(p);
    assert.deepEqual(await said(p), [`Asha: paid for ${asked.get(p.phone)?.order}`]);
  });
});

describe("a value in what arrives", () => {
  const match = { by: "match", matchPath: "order.id", matchValue: "{{values.order.id}}" } as const;

  it("finds the customer who has it", async () => {
    const a = await publish(match);
    const [asha, ravi] = await Promise.all([start(a, "Asha"), start(a, "Ravi")]);
    await Promise.all([waiting(asha), waiting(ravi)]);
    await answer(a.id, matchScope(a.id, "payment", asked.get(asha.phone)?.order), "paid");
    await ended(asha);
    assert.deepEqual(await said(asha), [`Asha: paid for ${asked.get(asha.phone)?.order}`]);
    assert.equal((await automations.kairos.getRun(ravi.runId))?.run.status, "waiting");
  });

  it("doesn't wait when there is nothing to recognise it by", async () => {
    const a = await publish({ ...match, matchValue: "{{contact.email}}" });
    const p = await start(a, "Asha");
    const r = await ended(p);
    assert.deepEqual(await said(p), ["Still waiting for your payment."]);
    assert.equal(r.waits.length, 0);
  });
});

it("keeps the links out of what is stored of a run", async () => {
  const [row] = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from kairos.step s join kairos.run r on r.id = s.run_id
        where r.tenant_id = ${org} and s.result::text like '%webhooks/answer%'`,
  );
  assert.equal(row?.n, 0);
});
