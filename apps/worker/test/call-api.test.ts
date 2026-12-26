import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { encryptSecret } from "@relay/core";
import {
  type AutomationDefinition,
  type AutomationRunInput,
  apiCallLimits,
  type CallApiConfig,
  describeRun,
  emptyDefinition,
  type HistoryStep,
} from "@relay/core/automations";
import { createDb, eq, schema, sql } from "@relay/db";
import { createCallTurns } from "../src/automations/call-api";
import { createAutomations } from "../src/automations/runtime";

/*
 * "Call an API" inside a real run, on the local drill database with a small fake shop: the answer is used
 * by the next step, failures take their own way, and an order is never placed twice.
 */
const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
assert.match(URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");
const { db, sql: pg } = createDb(URL);
const secretKey = Buffer.alloc(32, 7).toString("base64");

type Seen = { method?: string; url?: string; headers: IncomingHttpHeaders; body: string };
const seen: Seen[] = [];
/** The shop's next answers, in order; the last one stays. */
let answers: { status: number; body?: string }[] = [];
const shop = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => {
    body += d;
  });
  req.on("end", () => {
    seen.push({ method: req.method, url: req.url, headers: req.headers, body });
    const a = answers.length > 1 ? answers.shift() : answers[0];
    res.writeHead(a?.status ?? 200, { "content-type": "application/json" });
    res.end(a?.body);
  });
});
await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
const at = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;

let pauses: number[] = [];
const automations = createAutomations({
  db,
  redis: { publish: async () => 0 },
  outbox: { add: async () => 0 } as never,
  outboxJobOptions: {},
  databaseUrl: URL,
  listenUrl: URL,
  canType: () => false,
  apiCalls: { secretKey, allowPrivate: true, turn: async () => pauses.shift() ?? 0 },
});

const T = Date.now().toString(36);
const [org, branch, channel] = [`org_ca${T}`, `br_ca${T}`, `ch_ca${T}`];
const keyId = `sak_ca${T}`;
let n = 0;

function flow(c: Partial<CallApiConfig>): AutomationDefinition {
  const def = emptyDefinition({
    type: "message_received",
    mode: "keyword",
    keywords: [`go${n}`],
    match: "exact",
  });
  def.rules = { ...def.rules, typing: false };
  const say = (id: string, text: string) => ({
    id,
    type: "send_message",
    version: 1,
    config: { text, media: null },
  });
  def.nodes = [
    {
      id: "api",
      type: "call_api",
      version: 1,
      config: {
        method: "GET",
        url: `${at}/orders/{{contact.first_name}}`,
        saveAs: "order",
        pick: [{ name: "status", path: "order.status" }],
        ...c,
      },
    },
    say("ok", "Your order is {{values.order.status}}."),
    say("bad", "Sorry ({{values.order.http_status|no answer}}): {{values.order.error}}"),
  ];
  def.edges = [
    { id: "1", source: "trigger", sourceHandle: "next", target: "api" },
    { id: "2", source: "api", sourceHandle: "next", target: "ok" },
    { id: "3", source: "api", sourceHandle: "failed", target: "bad" },
  ];
  return def;
}

/** Publishes the flow, writes its keyword as a new customer, and waits for what they get back. */
async function run(c: Partial<CallApiConfig>, ms = 20_000) {
  n++;
  const def = flow(c);
  const [automation, version] = [`aut_ca${T}_${n}`, `autv_ca${T}_${n}`];
  await db.insert(schema.automation).values({
    id: automation,
    organizationId: org,
    branchId: branch,
    name: `Orders ${n}`,
    channelAccountId: channel,
    status: "live",
    draft: def,
    liveVersionId: version,
    triggerType: "message_received",
  });
  await db.insert(schema.automationVersion).values({
    id: version,
    automationId: automation,
    organizationId: org,
    number: 1,
    definition: def,
    checksum: "test",
  });
  const [contactId, identityId, conversationId, messageId] = ["ct", "cid", "conv", "msg"].map(
    (p) => `${p}_ca${T}_${n}`,
  ) as [string, string, string, string];
  const phone = `97150${String(n).padStart(7, "0")}`;
  const base = { organizationId: org, branchId: branch };
  await db.insert(schema.contact).values({ id: contactId, ...base, name: "Asha Rao", phone });
  await db.insert(schema.contactIdentity).values({
    id: identityId,
    ...base,
    contactId,
    channelType: "whatsapp",
    scope: "waba",
    externalId: phone,
  });
  await db.insert(schema.conversation).values({
    id: conversationId,
    ...base,
    channelAccountId: channel,
    kind: "direct",
    contactId,
    contactIdentityId: identityId,
    status: "open",
    windowExpiresAt: new Date(Date.now() + 86_400_000),
  });
  await db.transaction(async (tx) => {
    await tx.insert(schema.message).values({
      id: messageId,
      organizationId: org,
      conversationId,
      channelAccountId: channel,
      direction: "inbound",
      senderType: "contact",
      type: "text",
      content: { type: "text", text: `go${n}` },
      status: "received",
      sentAt: new Date(),
    });
    await automations.onInbound(tx as never, {
      messageId,
      ...base,
      channelAccountId: channel,
      conversationId,
      contactId,
      type: "text",
      text: `go${n}`,
      reply: null,
      adId: null,
      optOut: null,
    });
  });
  const end = Date.now() + ms;
  for (;;) {
    const [r] = await automations.kairos.listRuns({
      labels: { conversationId },
      workflow: "relay.automation",
    });
    if (r && ["completed", "failed"].includes(r.status)) {
      const full = await automations.kairos.getRun(r.id);
      const [sent] = await db
        .select()
        .from(schema.message)
        .where(
          sql`${schema.message.conversationId} = ${conversationId} and ${schema.message.senderType} = 'bot'`,
        );
      return {
        status: r.status,
        text: (sent?.content as { text?: string } | undefined)?.text,
        stored: JSON.stringify(full),
        def,
        full,
      };
    }
    if (Date.now() > end) throw new Error("the run didn't finish");
    await new Promise((x) => setTimeout(x, 80));
  }
}

before(async () => {
  await pg.unsafe("drop schema if exists kairos cascade");
  await db.insert(schema.organization).values({ id: org, name: "Lumen", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn${T}`,
    displayName: "Lumen",
    credentials: "test",
    status: "active",
    branchId: branch,
  });
  await db.insert(schema.savedApiKey).values({
    id: keyId,
    organizationId: org,
    branchId: branch,
    name: "Shop",
    origin: at,
    header: "Authorization",
    secret: encryptSecret({ value: "Bearer very-secret" }, secretKey),
    hint: "cret",
  });
  await automations.startWorker(automations.worker());
});
beforeEach(() => {
  seen.length = 0;
  pauses = [];
  answers = [{ status: 200, body: '{"order":{"status":"on the way"}}' }];
});
after(async () => {
  await automations.kairos.close();
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  shop.closeAllConnections();
  shop.close();
  await pg.end();
});

describe("Call an API in a run", () => {
  it("uses the answer in the next message, with the saved key, and keeps the key out of the run", async () => {
    const r = await run({ keyId });
    assert.equal(r.text, "Your order is on the way.");
    assert.equal(seen[0]?.url, "/orders/Asha");
    assert.equal(seen[0]?.headers.authorization, "Bearer very-secret");
    assert.ok(!r.stored.includes("very-secret"));
    const steps = (r.full?.steps ?? []) as unknown as Record<string, unknown>[];
    const said = describeRun({
      def: r.def,
      input: { trigger: { kind: "message", text: "go" } } as AutomationRunInput,
      steps: steps.map((s) => ({
        name: s.name,
        kind: s.kind,
        status: s.status,
        result: s.result,
        error: s.error ?? null,
        startedAt: s.started_at ?? null,
        completedAt: s.completed_at ?? null,
        wakeAt: null,
      })) as HistoryStep[],
      messages: {},
      status: "completed",
      error: null,
      createdAt: new Date(),
      finishedAt: new Date(),
    });
    const line = said.find((h) => h.nodeId === "api");
    assert.match(line?.text ?? "", /^Called 127\.0\.0\.1:\d+ \(200, /);
    assert.deepEqual(line?.saved, { name: "order", value: "on the way" });
    assert.equal(said.filter((h) => h.nodeId === "api").length, 1);
  });

  it("looks up again when their system is down for a moment", async () => {
    answers = [{ status: 503 }, { status: 200, body: '{"order":{"status":"packed"}}' }];
    assert.equal((await run({})).text, "Your order is packed.");
    assert.equal(seen.length, 2);
  });

  it("takes “Didn't work” with the reason when it keeps failing, and the run goes on", async () => {
    answers = [{ status: 404, body: "no such order" }];
    const r = await run({});
    assert.deepEqual(
      [r.status, r.text],
      ["completed", "Sorry (404): Their system answered 404: no such order"],
    );
    assert.equal(seen.length, 1, "a clear no isn't asked again");
  });

  it("never places an order twice, and marks it so their system can tell a repeat", async () => {
    answers = [{ status: 503, body: "busy" }];
    const r = await run({
      method: "POST",
      bodyType: "json",
      body: '{"phone":"{{contact.phone}}","name":"{{contact.name}}"}',
    });
    assert.match(r.text ?? "", /^Sorry \(503\)/);
    assert.equal(seen.length, 1);
    assert.deepEqual(JSON.parse(seen[0]?.body ?? ""), {
      phone: `97150${String(n).padStart(7, "0")}`,
      name: "Asha Rao",
    });
    assert.match(String(seen[0]?.headers["idempotency-key"]), /^run_/);
  });

  it("doesn't send a key to another website, or without the key when it was deleted", async () => {
    const elsewhere = await run({ keyId, url: `${at.replace("127.0.0.1", "localhost")}/x` });
    assert.match(elsewhere.text ?? "", /belongs to another website/);
    assert.match((await run({ keyId: "sak_gone" })).text ?? "", /key was deleted/);
    assert.equal(seen.length, 0);
  });

  it("waits for its turn over the limit, then calls", async () => {
    pauses = [200, 200];
    assert.equal((await run({})).text, "Your order is on the way.");
    assert.equal(seen.length, 1);
  });
});

describe("the limit per minute", () => {
  it("lets a business call so often, holds the rest up, and holds nobody up without Redis", async () => {
    const counts = new Map<string, number>();
    const turn = createCallTurns({
      incr: async (k) => {
        counts.set(k, (counts.get(k) ?? 0) + 1);
        return counts.get(k) ?? 0;
      },
      expire: async () => 1,
    });
    const waits: number[] = [];
    for (let i = 0; i < apiCallLimits.callsPerMinute + 1; i++) waits.push(await turn("org_a"));
    // The minute can turn over while counting; then nobody waits.
    if (counts.size === 1) {
      assert.ok(waits.slice(0, -1).every((w) => w === 0));
      assert.ok((waits.at(-1) ?? 0) > 0 && (waits.at(-1) ?? 0) <= 80_000);
    }
    assert.equal(await turn("org_b"), 0);
    const down = createCallTurns({
      incr: async () => {
        throw new Error("down");
      },
      expire: async () => 0,
    });
    assert.equal(await down("org_a"), 0);
  });
});
