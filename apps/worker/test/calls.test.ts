import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createChannelRegistry, parseWhatsAppWebhook } from "@relay/channels";
import { createDb, eq, schema } from "@relay/db";
import { createIngest } from "../src/channels/ingest";

/*
 * WhatsApp call webhooks on the local drill database: a customer's call becomes a ringing call plus a
 * "call" entry in the chat, its end settles both (talked, missed, declined), and repeats change nothing.
 */

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(URL);
const T = Date.now().toString(36);
const ids = { org: `org_call_${T}`, branch: `br_call_${T}`, channel: `ch_call_${T}` };
const PHONE_ID = `pn_call_${T}`;
const WABA = `waba_${T}`;
const BUSINESS = "15550009999";
const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
const registry = createChannelRegistry({
  meta: { baseUrl: "http://127.0.0.1:9", version: "v23.0", timeoutMs: 1000, appId: "1" },
});

const webhook = (calls: Record<string, unknown>[]) =>
  parseWhatsAppWebhook({
    object: "whatsapp_business_account",
    entry: [
      {
        id: WABA,
        changes: [
          {
            field: "calls",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: BUSINESS, phone_number_id: PHONE_ID },
              contacts: [{ profile: { name: "Hana Caller" }, wa_id: "971500000777" }],
              calls,
            },
          },
        ],
      },
    ],
  });
const connect = (id: string, at = new Date()) =>
  webhook([
    {
      id,
      from: "971500000777",
      to: BUSINESS,
      event: "connect",
      timestamp: String(Math.floor(at.getTime() / 1000)),
      direction: "USER_INITIATED",
      session: { sdp_type: "offer", sdp: OFFER },
    },
  ]);
const terminate = (id: string, talked: number | null) => {
  const end = Math.floor(Date.now() / 1000);
  return webhook([
    {
      id,
      from: "971500000777",
      to: BUSINESS,
      event: "terminate",
      direction: "USER_INITIATED",
      timestamp: String(end),
      status: "COMPLETED",
      ...(talked !== null
        ? { start_time: String(end - talked), end_time: String(end), duration: talked }
        : {}),
    },
  ]);
};

const callRow = async (externalId: string) =>
  (await db.select().from(schema.call).where(eq(schema.call.externalId, externalId)).limit(1))[0];
const messageOf = async (id: string | null | undefined) => {
  const [row] = await db
    .select()
    .from(schema.message)
    .where(eq(schema.message.id, id ?? ""))
    .limit(1);
  assert.ok(row, "the call has its chat entry");
  return { ...row, content: row.content as { status?: string; durationSec?: number } };
};
const previewOf = async (conversationId: string | undefined) => {
  const [conv] = await db
    .select()
    .from(schema.conversation)
    .where(eq(schema.conversation.id, conversationId ?? ""));
  assert.ok(conv);
  return { conv, text: (conv.lastMessagePreview as { text?: string } | null)?.text };
};

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: ids.org, name: "Lumen Calls Test", slug: `lumen-calls-${T}`, createdAt: new Date() });
  await db
    .insert(schema.branch)
    .values({ id: ids.branch, organizationId: ids.org, name: "Marina", slug: `marina-calls-${T}` });
  await db.insert(schema.channelAccount).values({
    id: ids.channel,
    organizationId: ids.org,
    type: "whatsapp",
    provider: "meta",
    externalId: PHONE_ID,
    displayName: "Lumen calls test",
    credentials: "test",
    status: "active",
    branchId: ids.branch,
    settings: { calling: true },
  });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, ids.org));
  await pg.end();
});

describe("WhatsApp calls in the worker", () => {
  it("rings: stores the call, its chat entry and opens the reply window; repeats change nothing", async () => {
    const { ingest } = createIngest(db, registry);
    const first = await ingest(connect(`wacid.a_${T}`));
    const row = await callRow(`wacid.a_${T}`);
    assert.equal(row?.status, "ringing");
    assert.equal(row?.offerSdp, OFFER);
    assert.equal(row?.direction, "inbound");
    const msg = await messageOf(row?.messageId);
    assert.equal(msg.type, "call");
    assert.equal(msg.content.status, "ringing");
    const { conv, text } = await previewOf(row?.conversationId);
    assert.ok(conv.windowExpiresAt && conv.windowExpiresAt > new Date());
    assert.equal(text, "Incoming voice call");
    assert.ok(
      first.changed.some((c) => c.event.type === "call.updated" && c.event.status === "ringing"),
      "the browser is told it rings",
    );

    const again = await ingest(connect(`wacid.a_${T}`));
    assert.equal(again.changed.length, 0);
    const calls = await db
      .select()
      .from(schema.call)
      .where(eq(schema.call.externalId, `wacid.a_${T}`));
    assert.equal(calls.length, 1);
  });

  it("an answered call ends with its length", async () => {
    const { ingest } = createIngest(db, registry);
    // What the API does when a teammate answers.
    await db
      .update(schema.call)
      .set({ status: "active", answeredAt: new Date(Date.now() - 42_000), offerSdp: null })
      .where(eq(schema.call.externalId, `wacid.a_${T}`));
    const res = await ingest(terminate(`wacid.a_${T}`, 42));
    const row = await callRow(`wacid.a_${T}`);
    assert.equal(row?.status, "ended");
    assert.equal(row?.durationSec, 42);
    assert.ok(row?.startedAt);
    assert.equal(row?.offerSdp, null);
    const msg = await messageOf(row?.messageId);
    assert.deepEqual([msg.content.status, msg.content.durationSec], ["ended", 42]);
    assert.ok(res.changed.some((c) => c.event.type === "call.updated" && c.event.status === "ended"));
    // The same end again keeps everything as it was.
    await ingest(terminate(`wacid.a_${T}`, 42));
    assert.equal((await callRow(`wacid.a_${T}`))?.status, "ended");
  });

  it("a call nobody picked up is missed", async () => {
    const { ingest } = createIngest(db, registry);
    await ingest(connect(`wacid.b_${T}`));
    await ingest(terminate(`wacid.b_${T}`, null));
    const row = await callRow(`wacid.b_${T}`);
    assert.equal(row?.status, "missed");
    assert.equal(row?.durationSec, null);
    assert.equal((await previewOf(row?.conversationId)).text, "Missed voice call");
  });

  it("a declined call stays declined when its end arrives", async () => {
    const { ingest } = createIngest(db, registry);
    await ingest(connect(`wacid.c_${T}`));
    await db
      .update(schema.call)
      .set({ status: "rejected" })
      .where(eq(schema.call.externalId, `wacid.c_${T}`));
    await ingest(terminate(`wacid.c_${T}`, null));
    assert.equal((await callRow(`wacid.c_${T}`))?.status, "rejected");
  });

  it("a call that reaches us too late to answer is stored as missed, without ringing", async () => {
    const { ingest } = createIngest(db, registry);
    const res = await ingest(connect(`wacid.d_${T}`, new Date(Date.now() - 5 * 60_000)));
    const row = await callRow(`wacid.d_${T}`);
    assert.equal(row?.status, "missed");
    assert.equal(row?.offerSdp, null);
    assert.ok(!res.changed.some((c) => c.event.type === "call.updated" && c.event.status === "ringing"));
  });
});
