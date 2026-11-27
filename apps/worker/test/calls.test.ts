import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createChannelRegistry, parseWhatsAppWebhook } from "@relay/channels";
import { createDb, eq, schema } from "@relay/db";
import { createCallFiles, parseSummary } from "../src/calls/recording";
import { isAnnouncement } from "../src/calls/voice/bridge";
import { liveBridges } from "../src/calls/voice/registry";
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
  return { ...row, content: row.content as { status?: string; durationSec?: number; summary?: string } };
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

  describe("calls we place", () => {
    /** What the API stores when a teammate clicks Call (before WhatsApp's call id is known). */
    const placed = async (key: string) => {
      const [conv] = await db
        .select()
        .from(schema.conversation)
        .where(eq(schema.conversation.channelAccountId, ids.channel))
        .limit(1);
      assert.ok(conv);
      const id = `call_out_${key}_${T}`;
      const messageId = `msg_out_${key}_${T}`;
      await db.insert(schema.message).values({
        id: messageId,
        organizationId: ids.org,
        conversationId: conv.id,
        channelAccountId: ids.channel,
        direction: "outbound",
        senderType: "user",
        type: "call",
        content: { type: "call", callId: id, direction: "outbound", status: "ringing" },
        status: "sent",
        sentAt: new Date(),
      });
      await db.insert(schema.call).values({
        id,
        organizationId: ids.org,
        branchId: ids.branch,
        channelAccountId: ids.channel,
        conversationId: conv.id,
        messageId,
        externalId: `wacid.out_${key}_${T}`,
        direction: "outbound",
        status: "ringing",
        ringingAt: new Date(),
      });
      return { id, wacid: `wacid.out_${key}_${T}` };
    };
    const outbound = (call: Record<string, unknown>, statuses?: Record<string, unknown>[]) =>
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
                  ...(statuses ? { statuses } : { calls: [call] }),
                },
              },
            ],
          },
        ],
      });

    it("picked up: the answer is kept for the caller, then it ends with its length", async () => {
      const { ingest } = createIngest(db, registry);
      const { id, wacid } = await placed("a");
      const now = String(Math.floor(Date.now() / 1000));
      const rang = await ingest(
        outbound({}, [
          { id: wacid, type: "call", status: "RINGING", timestamp: now, biz_opaque_callback_data: id },
        ]),
      );
      assert.ok(
        rang.changed.some((c) => c.event.type === "call.updated" && c.event.direction === "outbound"),
      );
      const res = await ingest(
        outbound({
          id: wacid,
          to: "971500000777",
          from: BUSINESS,
          event: "connect",
          timestamp: now,
          direction: "BUSINESS_INITIATED",
          biz_opaque_callback_data: id,
          session: { sdp_type: "answer", sdp: OFFER },
        }),
      );
      const row = await callRow(wacid);
      assert.equal(row?.status, "active");
      assert.equal(row?.answerSdp, OFFER);
      assert.ok(res.changed.some((c) => c.event.type === "call.updated" && c.event.status === "active"));
      // Repeated: nothing changes.
      assert.equal(
        (
          await ingest(
            outbound({
              id: wacid,
              event: "connect",
              direction: "BUSINESS_INITIATED",
              timestamp: now,
              to: "971500000777",
              session: { sdp_type: "answer", sdp: OFFER },
            }),
          )
        ).changed.length,
        0,
      );
      await ingest(
        outbound({
          id: wacid,
          to: "971500000777",
          from: BUSINESS,
          event: "terminate",
          direction: "BUSINESS_INITIATED",
          timestamp: now,
          status: "COMPLETED",
          start_time: String(Number(now) - 65),
          end_time: now,
          duration: 65,
        }),
      );
      const ended = await callRow(wacid);
      assert.deepEqual([ended?.status, ended?.durationSec], ["ended", 65]);
      assert.equal((await messageOf(ended?.messageId)).content.status, "ended");
    });

    it("found by our own id when WhatsApp's id isn't stored yet", async () => {
      const { ingest } = createIngest(db, registry);
      const { id } = await placed("b");
      await db.update(schema.call).set({ externalId: id }).where(eq(schema.call.id, id));
      await ingest(
        outbound({
          id: `wacid.late_${T}`,
          to: "971500000777",
          event: "connect",
          timestamp: String(Math.floor(Date.now() / 1000)),
          direction: "BUSINESS_INITIATED",
          biz_opaque_callback_data: id,
          session: { sdp_type: "answer", sdp: OFFER },
        }),
      );
      const [row] = await db.select().from(schema.call).where(eq(schema.call.id, id));
      assert.equal(row?.status, "active");
      assert.equal(row?.externalId, `wacid.late_${T}`);
    });

    it("declined, and not picked up", async () => {
      const { ingest } = createIngest(db, registry);
      const now = String(Math.floor(Date.now() / 1000));
      const declined = await placed("c");
      await ingest(outbound({}, [{ id: declined.wacid, type: "call", status: "REJECTED", timestamp: now }]));
      await ingest(
        outbound({
          id: declined.wacid,
          to: "971500000777",
          event: "terminate",
          direction: "BUSINESS_INITIATED",
          timestamp: now,
          status: "COMPLETED",
        }),
      );
      assert.equal((await callRow(declined.wacid))?.status, "rejected");
      assert.equal((await previewOf((await callRow(declined.wacid))?.conversationId)).text, "Call declined");

      const unanswered = await placed("d");
      await ingest(
        outbound({
          id: unanswered.wacid,
          to: "971500000777",
          event: "terminate",
          direction: "BUSINESS_INITIATED",
          timestamp: now,
          status: "COMPLETED",
        }),
      );
      assert.equal((await callRow(unanswered.wacid))?.status, "missed");
      assert.equal((await previewOf((await callRow(unanswered.wacid))?.conversationId)).text, "No answer");
    });
  });

  describe("recordings, transcripts and summaries", () => {
    it("WhatsApp's recording becomes one file on the call's chat entry, even when sent twice", async () => {
      const { ingest } = createIngest(db, registry);
      const row = await callRow(`wacid.a_${T}`);
      assert.ok(row?.messageId);
      const hook = webhook([
        {
          id: `wacid.a_${T}`,
          event: "call_recording_available",
          timestamp: String(Math.floor(Date.now() / 1000)),
          call_recording: {
            type: "audio",
            audio: { id: `REC_${T}`, sha256: "HASH", mime_type: "audio/ogg; codecs=opus" },
          },
        },
      ]);
      const first = await ingest(hook);
      assert.equal(first.media.length, 1, "queued for download");
      assert.equal((await ingest(hook)).media.length, 0);
      const files = await db
        .select()
        .from(schema.attachment)
        .where(eq(schema.attachment.messageId, row.messageId));
      assert.deepEqual(
        files.map((f) => [f.kind, f.providerMediaId, f.status]),
        [["audio", `REC_${T}`, "pending"]],
      );
    });

    it("a transcript webhook is handed over for fetching", async () => {
      const { ingest } = createIngest(db, registry);
      const row = await callRow(`wacid.a_${T}`);
      const res = await ingest(
        webhook([
          {
            id: `wacid.a_${T}`,
            event: "call_transcript_available",
            timestamp: String(Math.floor(Date.now() / 1000)),
            call_transcript: { document: { id: `TR_${T}`, mime_type: "application/json" } },
          },
        ]),
      );
      assert.deepEqual(res.transcripts, [{ callId: row?.id, providerMediaId: `TR_${T}` }]);
    });

    it("summarises the transcript once, with next steps, and counts it", async () => {
      const row = await callRow(`wacid.a_${T}`);
      assert.ok(row);
      await db
        .update(schema.call)
        .set({
          transcript: {
            text: "",
            language: "en",
            durationSec: 42,
            lines: [
              { speaker: "customer", start: 0, end: 3, text: "Can I book a cleaning tomorrow at 10?" },
              {
                speaker: "business",
                start: 3,
                end: 6,
                text: "Yes, 10 am is free. I'll send the confirmation.",
              },
            ],
          },
        })
        .where(eq(schema.call.id, row.id));
      let asked = 0;
      const files = createCallFiles({
        db,
        redis: { publish: async () => 1 },
        mediaQueue: { add: async () => undefined } as never,
        callModel: async () => {
          asked++;
          return {
            text: '```json\n{"summary": "Customer booked a cleaning for tomorrow at 10.", "nextSteps": ["Send the confirmation"]}\n```',
            toolCalls: [],
            usage: { inputTokens: 120, cachedTokens: 0, outputTokens: 30 },
            model: "claude-haiku-5-5",
            latencyMs: 5,
            messages: [],
          };
        },
        model: "claude-haiku-5-5",
        monthlyCredits: 1000,
      });
      await files.summary({ data: { callId: row.id } } as never);
      await files.summary({ data: { callId: row.id } } as never);
      assert.equal(asked, 1, "a summary is made once");
      const after = await callRow(`wacid.a_${T}`);
      assert.deepEqual(
        [after?.summary?.text, after?.summary?.nextSteps],
        ["Customer booked a cleaning for tomorrow at 10.", ["Send the confirmation"]],
      );
      assert.equal(
        (await messageOf(after?.messageId)).content.summary,
        "Customer booked a cleaning for tomorrow at 10.",
      );
      const usage = await db
        .select()
        .from(schema.aiUsage)
        .where(eq(schema.aiUsage.stepKey, `summary_${row.id}`));
      assert.equal(usage.length, 1);
      assert.equal(usage[0]?.kind, "summary");
    });

    it("reads the model's JSON even with text around it", () => {
      assert.deepEqual(parseSummary('Here: {"summary": "Asked about prices.", "nextSteps": []}'), {
        summary: "Asked about prices.",
        nextSteps: [],
      });
      assert.equal(parseSummary("no json"), null);
    });
  });

  it("tells WhatsApp's recording announcement from the caller", () => {
    assert.equal(
      isAnnouncement(
        "The audio of this call will be recorded and transcribed for the following purpose: quality and training.",
      ),
      true,
    );
    assert.equal(isAnnouncement("This call is being recorded"), true);
    assert.equal(isAnnouncement("What time do you open tomorrow?"), false);
    assert.equal(isAnnouncement("I recorded a voice note for you"), false);
  });

  describe("the AI agent picks up", () => {
    const agentId = `agt_call_${T}`;
    const setAgent = (answerCalls: "off" | "always" | "no_answer") =>
      db.update(schema.aiAgent).set({ answerCalls }).where(eq(schema.aiAgent.id, agentId));

    before(async () => {
      await db.insert(schema.aiAgent).values({
        id: agentId,
        organizationId: ids.org,
        branchId: ids.branch,
        name: "Mira",
        handoff: { when: "", assignToUserId: null, message: "" },
        status: "live",
        answerUnclaimed: true,
        answerCalls: "off",
      });
    });

    it("off: the call only rings for the team", async () => {
      const { ingest } = createIngest(db, registry);
      const res = await ingest(connect(`wacid.e_${T}`));
      assert.deepEqual(res.voiceAnswers, []);
    });

    it("always: picks up at once; when nobody answers: after 20 s", async () => {
      const { ingest } = createIngest(db, registry);
      await setAgent("always");
      const now = await ingest(connect(`wacid.f_${T}`));
      assert.deepEqual(
        now.voiceAnswers.map((v) => [v.agentId, v.delayMs]),
        [[agentId, 0]],
      );
      await setAgent("no_answer");
      const later = await ingest(connect(`wacid.g_${T}`));
      assert.deepEqual(
        later.voiceAnswers.map((v) => v.delayMs),
        [20_000],
      );
      await setAgent("off");
    });

    it("a paused agent doesn't pick up; one that doesn't answer chats still takes calls", async () => {
      const { ingest } = createIngest(db, registry);
      await db
        .update(schema.aiAgent)
        .set({ answerCalls: "always", status: "paused" })
        .where(eq(schema.aiAgent.id, agentId));
      assert.deepEqual((await ingest(connect(`wacid.h_${T}`))).voiceAnswers, []);
      await db
        .update(schema.aiAgent)
        .set({ status: "live", answerUnclaimed: false })
        .where(eq(schema.aiAgent.id, agentId));
      assert.deepEqual(
        (await ingest(connect(`wacid.i_${T}`))).voiceAnswers.map((v) => v.agentId),
        [agentId],
      );
      await db
        .update(schema.aiAgent)
        .set({ answerUnclaimed: true, answerCalls: "off" })
        .where(eq(schema.aiAgent.id, agentId));
    });

    it("the customer hanging up closes the agent's call", async () => {
      const { ingest } = createIngest(db, registry);
      await ingest(connect(`wacid.j_${T}`));
      const row = await callRow(`wacid.j_${T}`);
      assert.ok(row);
      await db
        .update(schema.call)
        .set({ status: "active", answeredByAgentId: agentId })
        .where(eq(schema.call.id, row.id));
      const stopped: string[] = [];
      liveBridges.set(row.id, { openaiCallId: "rtc_x", stop: (r) => stopped.push(r ?? "stopped") });
      await ingest(terminate(`wacid.j_${T}`, 30));
      assert.deepEqual(stopped, ["customer_hung_up"]);
      liveBridges.delete(row.id);
    });
  });
});
