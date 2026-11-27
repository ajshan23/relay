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
