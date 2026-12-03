import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BookingDeps, RunContext } from "@relay/agent";
import { bookingConfirmation, runCallBookingTool } from "../src/calls/voice/answer";

/* The AI agent booking on a WhatsApp call: the same booking tools as chat, Yes said out loud, details on WhatsApp. */

const ctx: RunContext = {
  orgId: "org_1",
  branchId: "br_1",
  agentId: "agt_1",
  conversationId: "conv_1",
  contactId: "ct_1",
  mode: "live",
  timezone: "Asia/Dubai",
  now: new Date(),
};

function fakeBooking() {
  const calls: { name: string; input: unknown }[] = [];
  const result = {
    booked: true,
    reference: "AB12CD",
    service: "FlowFlex demo call",
    when: "Thursday 4 December, 11:00 am",
    time: "11:00 – 11:30 am Bahrain time",
    ourTime: "12:00 – 12:30 pm UAE time",
    meetLink: "https://meet.google.com/abc-defg-hij",
    status: "confirmed",
  };
  const deps: BookingDeps = {
    services: [
      { variantId: "var_demo", itemId: "item_demo", title: "FlowFlex demo call", durationMinutes: 30 },
    ],
    timezone: "Asia/Dubai",
    findTimes: async (input) => {
      calls.push({ name: "find", input });
      return { times: [{ date: "2026-12-04", time: "11:00", label: "Thu 11:00 am" }] };
    },
    book: async (input) => {
      calls.push({ name: "book", input });
      if ((input as { time: string }).time === "09:00") throw new Error("That time was just taken.");
      return result;
    },
    myBookings: async () => ({ bookings: [] }),
    move: async (input) => {
      calls.push({ name: "move", input });
      return { moved: true, ...result };
    },
    cancel: async (input) => {
      calls.push({ name: "cancel", input });
      return { cancelled: true };
    },
    invite: async (input) => {
      calls.push({ name: "invite", input });
      return { invited: true };
    },
  };
  return { deps, calls };
}

describe("Booking on a call", () => {
  it("finds times for a service by its id or item id", async () => {
    const { deps, calls } = fakeBooking();
    const sent: string[] = [];
    const out = await runCallBookingTool(
      "find_times",
      { service: "item_demo", date: "2026-12-04", partOfDay: "noon" },
      {
        booking: deps,
        ctx,
        sendText: async (_k, t) => {
          sent.push(t);
          return { ok: true };
        },
      },
    );
    assert.deepEqual(calls[0], { name: "find", input: { variantId: "var_demo", date: "2026-12-04" } });
    assert.ok((out as { times: unknown[] }).times.length);
    assert.deepEqual(sent, []);
  });

  it("books, then sends the details and the Meet link on WhatsApp", async () => {
    const { deps, calls } = fakeBooking();
    const sent: { key: string; text: string }[] = [];
    const out = (await runCallBookingTool(
      "book_time",
      { service: "var_demo", date: "2026-12-04", time: "11:00", notes: "Ajmal, restaurant, 2 branches" },
      {
        booking: deps,
        ctx,
        sendText: async (key, text) => {
          sent.push({ key, text });
          return { ok: true };
        },
      },
    )) as Record<string, unknown>;
    assert.deepEqual(calls[0]?.input, {
      variantId: "var_demo",
      date: "2026-12-04",
      time: "11:00",
      notes: "Ajmal, restaurant, 2 branches",
    });
    assert.equal(out.booked, true);
    assert.match(String(out.whatsapp), /just sent to their WhatsApp/);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.key, "call_booking:AB12CD");
    assert.equal(
      sent[0]?.text,
      [
        "FlowFlex demo call is booked ✅",
        "",
        "📅 Thursday 4 December, 11:00 am",
        "🕚 11:00 – 11:30 am Bahrain time (12:00 – 12:30 pm UAE time)",
        "🔗 Google Meet: https://meet.google.com/abc-defg-hij",
        "Reference: AB12CD",
      ].join("\n"),
    );
  });

  it("tells the model when the WhatsApp message couldn't go out", async () => {
    const { deps } = fakeBooking();
    const out = (await runCallBookingTool(
      "book_time",
      { service: "var_demo", date: "2026-12-04", time: "11:00" },
      { booking: deps, ctx, sendText: async () => ({ ok: false, reason: "window_closed" }) },
    )) as Record<string, unknown>;
    assert.match(String(out.whatsapp), /couldn't be sent/);
  });

  it("hands problems back to the model instead of failing the call", async () => {
    const { deps } = fakeBooking();
    const send = async () => ({ ok: true });
    assert.deepEqual(
      await runCallBookingTool(
        "book_time",
        { service: "var_demo", date: "2026-12-04", time: "09:00" },
        { booking: deps, ctx, sendText: send },
      ),
      { error: "That time was just taken." },
    );
    assert.match(
      String(
        (
          (await runCallBookingTool(
            "find_times",
            { service: "nope" },
            { booking: deps, ctx, sendText: send },
          )) as {
            error: string;
          }
        ).error,
      ),
      /isn't one of the services/,
    );
  });

  it("moves, cancels and invites by reference", async () => {
    const { deps, calls } = fakeBooking();
    const sent: string[] = [];
    const send = async (_k: string, t: string) => {
      sent.push(t);
      return { ok: true };
    };
    await runCallBookingTool(
      "move_booking",
      { reference: "AB12CD", date: "2026-12-05", time: "10:00" },
      { booking: deps, ctx, sendText: send },
    );
    await runCallBookingTool(
      "cancel_booking",
      { reference: "AB12CD" },
      { booking: deps, ctx, sendText: send },
    );
    await runCallBookingTool(
      "invite_to_booking",
      { reference: "AB12CD", email: " ajmal@example.com " },
      { booking: deps, ctx, sendText: send },
    );
    assert.deepEqual(
      calls.map((c) => c.name),
      ["move", "cancel", "invite"],
    );
    assert.deepEqual(calls[2]?.input, { reference: "AB12CD", email: "ajmal@example.com" });
    assert.match(sent[0] ?? "", /is moved ✅/);
    assert.equal(sent.length, 1);
  });

  it("leaves out what the booking doesn't have", () => {
    assert.equal(
      bookingConfirmation({ service: "Cleaning", when: "Friday 5 December, 4:00 pm" }),
      "Cleaning is booked ✅\n\n📅 Friday 5 December, 4:00 pm",
    );
  });
});
