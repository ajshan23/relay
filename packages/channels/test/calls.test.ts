import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseWhatsAppWebhook } from "../src/whatsapp/parse";
import { CUSTOMER, CUSTOMER_BSUID, contacts, envelope, PHONE_ID, WABA } from "./fixtures";

// biome-ignore lint/suspicious/noExplicitAny: tests reach into whichever event variant came back
type Loose = Record<string, any>;
const BUSINESS = "15550009999";
const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";

const calls = (call: Loose, extra: Loose = {}) =>
  parseWhatsAppWebhook(envelope({ contacts, calls: [call], ...extra }, "calls")) as never as Loose[];

describe("WhatsApp call webhooks", () => {
  it("turns a customer's call into call.connect with their offer", () => {
    const [e, ...rest] = calls({
      id: "wacid.1",
      from: CUSTOMER,
      to: BUSINESS,
      from_user_id: CUSTOMER_BSUID,
      event: "connect",
      timestamp: "1789380000",
      direction: "USER_INITIATED",
      session: { sdp_type: "offer", sdp: OFFER },
    });
    assert.equal(rest.length, 0);
    assert.equal(e?.kind, "call.connect");
    assert.equal(e?.accountExternalId, PHONE_ID);
    assert.equal(e?.callId, "wacid.1");
    assert.equal(e?.direction, "inbound");
    assert.deepEqual(e?.customer, {
      externalId: CUSTOMER_BSUID,
      scope: WABA,
      phone: CUSTOMER,
      username: null,
      profileName: "Hana Test",
    });
    assert.deepEqual(e?.session, { type: "offer", sdp: OFFER });
    assert.equal(e?.at.getTime(), 1789380000 * 1000);
  });

  it("finds the customer when Meta swaps from and to", () => {
    const [e] = calls({
      id: "wacid.2",
      from: BUSINESS,
      to: CUSTOMER,
      event: "connect",
      timestamp: "1789380000",
      direction: "USER_INITIATED",
      session: { sdp_type: "offer", sdp: OFFER },
    });
    assert.equal(e?.customer.phone, CUSTOMER);
    assert.equal(e?.customer.externalId, CUSTOMER_BSUID);
  });

  it("works for a caller known only by username (no phone)", () => {
    const [e] = parseWhatsAppWebhook(
      envelope(
        {
          contacts: [{ profile: { name: "Hidden", username: "hidden.one" }, user_id: "US.77" }],
          calls: [
            {
              id: "wacid.3",
              from_user_id: "US.77",
              event: "connect",
              timestamp: "1789380000",
              direction: "USER_INITIATED",
              session: { sdp_type: "offer", sdp: OFFER },
            },
          ],
        },
        "calls",
      ),
    ) as never as Loose[];
    assert.deepEqual(e?.customer, {
      externalId: "US.77",
      scope: WABA,
      phone: null,
      username: "hidden.one",
      profileName: "Hidden",
    });
  });

  it("reads an answered call's end with its length", () => {
    const [e] = calls({
      id: "wacid.1",
      from: CUSTOMER,
      to: BUSINESS,
      event: "terminate",
      direction: "USER_INITIATED",
      timestamp: "1789380200",
      status: "COMPLETED",
      start_time: "1789380010",
      end_time: "1789380130",
      duration: 120,
    });
    assert.equal(e?.kind, "call.terminate");
    assert.equal(e?.outcome, "completed");
    assert.equal(e?.durationSec, 120);
    assert.equal(e?.startedAt.getTime(), 1789380010 * 1000);
    assert.equal(e?.endedAt.getTime(), 1789380130 * 1000);
  });

  it("reads a missed call (never picked up) and a failed one", () => {
    const [missed] = calls({
      id: "wacid.4",
      from: CUSTOMER,
      to: BUSINESS,
      event: "terminate",
      direction: "USER_INITIATED",
      timestamp: "1789380200",
      status: "COMPLETED",
    });
    assert.equal(missed?.startedAt, null);
    assert.equal(missed?.durationSec, null);

    const [failed] = calls(
      {
        id: "wacid.5",
        from: CUSTOMER,
        to: BUSINESS,
        event: "terminate",
        timestamp: "1789380200",
        status: "FAILED",
      },
      { errors: [{ code: 138002, message: "Call failed", error_data: { details: "ICE failed" } }] },
    );
    assert.equal(failed?.outcome, "failed");
    assert.equal(failed?.errors[0].code, 138002);
    assert.equal(failed?.errors[0].details, "ICE failed");
  });

  it("reads the status of a call we placed and ignores message statuses", () => {
    const events = parseWhatsAppWebhook(
      envelope(
        {
          statuses: [
            {
              id: "wacid.6",
              type: "call",
              status: "RINGING",
              timestamp: "1789380000",
              recipient_id: CUSTOMER,
            },
            { id: "wamid.x", status: "delivered", timestamp: "1789380000" },
          ],
        },
        "calls",
      ),
    ) as never as Loose[];
    assert.equal(events.length, 1);
    assert.equal(events[0]?.kind, "call.status");
    assert.equal(events[0]?.status, "ringing");
  });

  it("skips calls without an id or event", () => {
    assert.deepEqual(calls({ from: CUSTOMER, event: "connect" }), []);
    assert.deepEqual(calls({ id: "wacid.7", from: CUSTOMER }), []);
  });
});

import { createGraphClient } from "../src/meta/graph";
import {
  answerCall,
  callErrorText,
  getCallPermission,
  parseCallTranscript,
  recordingFields,
  startCall,
} from "../src/whatsapp/calls";
import { buildWhatsAppSendBody } from "../src/whatsapp/send";

/** A Graph client whose answers are scripted, recording what was asked. */
function scripted(answer: (url: string, body: unknown) => { status?: number; json: unknown }) {
  const asked: { url: string; method: string; body: unknown }[] = [];
  const graph = createGraphClient({
    baseUrl: "https://graph.test",
    version: "v23.0",
    timeoutMs: 1000,
    appId: "1",
    fetch: (async (url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(String(init.body)) : null;
      asked.push({ url: String(url), method: init.method ?? "GET", body });
      const a = answer(String(url), body);
      return new Response(JSON.stringify(a.json), { status: a.status ?? 200 });
    }) as typeof fetch,
  });
  return { graph, asked };
}

describe("Calling customers", () => {
  it("reads a temporary permission, by phone", async () => {
    const { graph, asked } = scripted(() => ({
      json: {
        permission: { status: "temporary", expiration_time: 1790000000 },
        actions: [
          { action_name: "send_call_permission_request", can_perform_action: true, limits: [] },
          { action_name: "start_call", can_perform_action: true, limits: [] },
        ],
      },
    }));
    const p = await getCallPermission(graph, "PN", "tok", { phone: "971500000777", userId: null });
    assert.match(asked[0]?.url ?? "", /PN\/call_permissions\?user_wa_id=971500000777$/);
    assert.equal(p.status, "temporary");
    assert.equal(p.canCall, true);
    assert.equal(p.expiresAt?.getTime(), 1790000000 * 1000);
  });

  it("no permission: can ask, can't call; asks by BSUID when there is no phone", async () => {
    const { graph, asked } = scripted(() => ({
      json: {
        permission: { status: "no_permission" },
        actions: [
          { action_name: "send_call_permission_request", can_perform_action: true },
          { action_name: "start_call", can_perform_action: false },
        ],
      },
    }));
    const p = await getCallPermission(graph, "PN", "tok", { phone: null, userId: "US.77" });
    assert.match(asked[0]?.url ?? "", /recipient=US\.77$/);
    assert.deepEqual([p.status, p.canCall, p.canAsk], ["none", false, true]);
  });

  it("a weekly limit says when asking is possible again", async () => {
    const { graph } = scripted(() => ({
      json: {
        permission: { status: "no_permission" },
        actions: [
          {
            action_name: "send_call_permission_request",
            can_perform_action: false,
            limits: [
              { time_period: "P7D", max_allowed: 2, current_usage: 2, limit_expiration_time: 1790000000 },
            ],
          },
        ],
      },
    }));
    const p = await getCallPermission(graph, "PN", "tok", { phone: "1", userId: null });
    assert.equal(p.canAsk, false);
    assert.equal(p.askAgainAt?.getTime(), 1790000000 * 1000);
  });

  it("places a call with our offer and our id, and returns WhatsApp's call id", async () => {
    const { graph, asked } = scripted(() => ({
      json: { messaging_product: "whatsapp", calls: [{ id: "wacid.OUT" }] },
    }));
    const id = await startCall(graph, "PN", "tok", {
      to: { phone: "971500000777", userId: "US.77" },
      sdp: OFFER,
      ourCallId: "call_1",
    });
    assert.equal(id, "wacid.OUT");
    assert.deepEqual(asked[0]?.body, {
      messaging_product: "whatsapp",
      to: "971500000777",
      action: "connect",
      session: { sdp_type: "offer", sdp: OFFER },
      biz_opaque_callback_data: "call_1",
    });
  });

  it("explains WhatsApp's call refusals in plain words", async () => {
    const { graph } = scripted(() => ({
      status: 401,
      json: { error: { message: "No approved call permission found", code: 138006 } },
    }));
    await assert.rejects(
      startCall(graph, "PN", "tok", { to: { phone: "1", userId: null }, sdp: OFFER, ourCallId: "c" }),
      (err: { code?: number }) => {
        assert.match(callErrorText(err.code) ?? "", /haven't allowed calls/);
        return true;
      },
    );
  });

  it("builds the ask-to-call message", () => {
    const body = buildWhatsAppSendBody(
      { kind: "direct", phone: "971500000777", userId: null },
      { type: "interactive", kind: "call_permission_request", body: "May we call you?" },
      "msg_1",
    ) as Loose;
    assert.deepEqual(body.interactive, {
      type: "call_permission_request",
      action: { name: "call_permission_request" },
      body: { text: "May we call you?" },
    });
  });

  it("reads the customer's answer to a call we placed, with our id", () => {
    const [e] = calls({
      id: "wacid.OUT",
      to: CUSTOMER,
      from: BUSINESS,
      event: "connect",
      timestamp: "1789380000",
      direction: "BUSINESS_INITIATED",
      biz_opaque_callback_data: "call_1",
      session: { sdp_type: "answer", sdp: OFFER },
    });
    assert.equal(e?.direction, "outbound");
    assert.equal(e?.ourCallId, "call_1");
    assert.equal(e?.session.type, "answer");
    assert.equal(e?.customer.phone, CUSTOMER);
  });
});

describe("Call recording and transcript", () => {
  it("asks WhatsApp to record and transcribe, with one announcement", async () => {
    const { graph, asked } = scripted(() => ({ json: { success: true } }));
    await answerCall(graph, "PN", "tok", "wacid.1", OFFER, "call_1", {
      recording: true,
      transcription: true,
      purpose: "quality and training",
      language: "en",
    });
    const accept = asked.find((a) => (a.body as Loose)?.action === "accept")?.body as Loose;
    const on = { status: "ENABLED", purpose: "quality and training", announcement_language: "en" };
    assert.deepEqual([accept.recording, accept.transcription], [on, on]);
    // pre_accept never carries it, and off means no fields at all.
    assert.equal((asked[0]?.body as Loose | undefined)?.recording, undefined);
    assert.deepEqual(recordingFields(null), {});
  });

  it("reads the recording and transcript webhooks", () => {
    const [rec] = calls({
      id: "wacid.1",
      event: "call_recording_available",
      timestamp: "1789380300",
      call_recording: {
        type: "audio",
        audio: { id: "MEDIA_REC", sha256: "HASH", mime_type: "audio/ogg; codecs=opus" },
      },
    });
    assert.equal(rec?.kind, "call.recording");
    assert.deepEqual(rec?.media, {
      providerMediaId: "MEDIA_REC",
      sha256: "HASH",
      mimeType: "audio/ogg; codecs=opus",
    });
    const [tr] = calls({
      id: "wacid.1",
      event: "call_transcription_available",
      timestamp: "1789380300",
      biz_opaque_callback_data: "call_1",
      call_transcript: { document: { id: "MEDIA_TR", sha256: "H2", mime_type: "application/json" } },
    });
    assert.equal(tr?.kind, "call.transcript");
    assert.equal(tr?.document.providerMediaId, "MEDIA_TR");
    assert.equal(tr?.ourCallId, "call_1");
    // The name live webhooks actually use (Meta's docs say "transcription").
    const [live] = calls({
      id: "wacid.1",
      event: "call_transcript_available",
      timestamp: "1789380300",
      call_transcript: { document: { id: "MEDIA_TR2", mime_type: "application/json" } },
    });
    assert.equal(live?.kind, "call.transcript");
    assert.equal(live?.document.providerMediaId, "MEDIA_TR2");
  });

  it("trims WhatsApp's transcript to speakers, times and text", () => {
    const t = parseCallTranscript({
      metadata: { processed_at: "2026-11-27T10:00:00Z" },
      transcript: {
        text: "[Business] Hello, Lumen Clinics. [Customer] Hi, can I book tomorrow?",
        language: "en",
        duration: 12.4,
        confidence: 0.93,
        segments: [
          {
            id: 0,
            speaker: "Business",
            channel: 0,
            start: 0.2,
            end: 2.1,
            text: "Hello, Lumen Clinics.",
            words: [{ word: "Hello" }],
          },
          { id: 1, speaker: "Customer", channel: 1, start: 2.5, end: 5, text: " Hi, can I book tomorrow? " },
          { id: 2, speaker: "Customer", channel: 1, start: 6, end: 6.1, text: "" },
        ],
      },
    });
    assert.equal(t.language, "en");
    assert.equal(t.durationSec, 12);
    assert.deepEqual(t.lines, [
      { speaker: "business", start: 0.2, end: 2.1, text: "Hello, Lumen Clinics." },
      { speaker: "customer", start: 2.5, end: 5, text: "Hi, can I book tomorrow?" },
    ]);
  });
});
