import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  callHistory,
  callModelFrom,
  realtimeCostMicros,
  realtimeCredits,
  realtimeSession,
  transcriptionHints,
  voicePrompt,
} from "../src/voice";

const agent = {
  name: "Mira",
  role: "the front desk",
  businessName: "Lumen Clinics",
  instructions: "Answer questions about our dental services.",
  tone: "warm and caring",
  languages: ["English", "Arabic"],
  handoffWhen: "they ask about a refund",
};

describe("The agent on a call", () => {
  it("speaks for the business, in spoken style, with the hand-over rule", () => {
    const p = voicePrompt(agent, { contactName: "Hana", now: "Friday 28 November, 10:00" });
    assert.match(p, /You are Mira, the front desk at Lumen Clinics\. You are on a WhatsApp voice call/);
    assert.match(p, /Answer questions about our dental services\./);
    assert.match(p, /warm and caring/);
    assert.match(p, /English, Arabic/);
    assert.match(p, /they ask about a refund/);
    assert.match(p, /search_knowledge/);
    assert.match(p, /The caller's name: Hana\. Now for the business: Friday 28 November, 10:00\./);
    // Nothing about WhatsApp typing: no buttons, bold or emoji rules.
    assert.doesNotMatch(p, /reply_with_options|\*bold\*|emoji/);
  });

  it("builds the Realtime session with its tools and a known voice", () => {
    const s = realtimeSession({ instructions: "hi", voice: "cedar" });
    assert.equal(s.model, "gpt-realtime-2.1-mini");
    assert.equal(s.audio.output.voice, "cedar");
    assert.equal(s.audio.input.turn_detection.type, "server_vad");
    assert.deepEqual(
      s.tools.map((t) => t.name),
      ["search_knowledge", "hand_to_person", "end_call"],
    );
    assert.equal(realtimeSession({ instructions: "hi", voice: "nope" }).audio.output.voice, "marin");
  });

  it("says it can't book when there are no booking tools, and never re-asks what was said", () => {
    const p = voicePrompt(agent);
    assert.match(p, /You can't book or change anything on this call: never say you can/);
    assert.match(p, /never ask for something they already said/);
    assert.match(p, /"I have a restaurant" answers what kind of business they run/);
    assert.match(p, /written for WhatsApp chat/);
    assert.doesNotMatch(p, /## Bookings|find_times/);
  });

  it("books on the call when the branch takes bookings", () => {
    const booking = {
      services: [{ variantId: "var_demo", title: "FlowFlex demo call", durationMinutes: 30 }],
      timezone: "the customer's own time (Bahrain, Asia/Bahrain)",
    };
    const p = voicePrompt(agent, { booking });
    assert.match(p, /## Bookings/);
    assert.match(p, /Only after they say yes, use book_time/);
    assert.match(p, /the customer's own time \(Bahrain, Asia\/Bahrain\)/);
    assert.match(p, /A caller who wants to book is not a reason to hand over/);
    assert.doesNotMatch(p, /You can't book/);
    const s = realtimeSession({ instructions: p, voice: "marin", booking });
    assert.deepEqual(
      s.tools.map((t) => t.name),
      [
        "search_knowledge",
        "hand_to_person",
        "end_call",
        "find_times",
        "book_time",
        "my_bookings",
        "move_booking",
        "cancel_booking",
        "invite_to_booking",
      ],
    );
    assert.match(JSON.stringify(s.tools[3]), /var_demo = FlowFlex demo call \(30 min\)/);
    // No services: no booking tools.
    assert.equal(
      realtimeSession({ instructions: p, voice: "marin", booking: { ...booking, services: [] } }).tools
        .length,
      3,
    );
  });

  it("brings in the chat before the call, newest lines that fit, oldest first", () => {
    const at = new Date("2026-12-01T08:00:00Z");
    const lines = [
      { from: "customer" as const, text: "old ".repeat(200), at },
      { from: "agent" as const, text: "Your demo is booked for Thursday.", at },
      { from: "customer" as const, text: "I run a  restaurant", at },
    ];
    const h = callHistory(lines, { agentName: "Mira", timezone: "Asia/Dubai" });
    assert.equal(
      h.split("\n").slice(1).join("\n"),
      "[Tue 1 Dec] You (Mira): Your demo is booked for Thursday.\n[Tue 1 Dec] Customer: I run a restaurant",
    );
    assert.match(h.split("\n")[0] ?? "", /^\[Tue 1 Dec\] Customer: (old ){100}…$/);
    assert.equal(
      callHistory(lines, { agentName: "Mira", timezone: "Asia/Dubai", maxLines: 1 }).split("\n").length,
      1,
    );
    const p = voicePrompt(agent, { history: h, facts: { City: "Dubai" } });
    assert.match(p, /## Earlier with this customer\n[\s\S]*don't ask it again[\s\S]*I run a restaurant/);
    assert.match(p, /## About the caller\n- City: Dubai/);
    assert.doesNotMatch(voicePrompt(agent), /Earlier with this customer|About the caller/);
  });

  it("gives the transcriber the language and the words that come up", () => {
    assert.deepEqual(transcriptionHints({ languages: ["English"], words: ["Lumen", "Mira", "Lumen"] }), {
      language: "en",
      prompt:
        "A WhatsApp phone call with a business. The caller speaks English. Words that may come up: Lumen, Mira.",
    });
    const many = transcriptionHints({ languages: ["English", "Arabic", "Hindi"] });
    assert.equal(many.language, undefined);
    assert.match(many.prompt, /English or Arabic or Hindi/);
    const s = realtimeSession({ instructions: "hi", voice: "marin", transcription: many });
    assert.equal(s.audio.input.transcription.model, "gpt-4o-transcribe");
    assert.equal(s.audio.input.transcription.prompt, many.prompt);
  });

  it("picks the call model from VOICE_MODEL only when Relay knows it", () => {
    assert.equal(callModelFrom({}), "gpt-realtime-2.1-mini");
    assert.equal(callModelFrom({ VOICE_MODEL: "gpt-realtime-2.1" }), "gpt-realtime-2.1");
    assert.equal(callModelFrom({ VOICE_MODEL: "made-up" }), "gpt-realtime-2.1-mini");
  });

  it("prices a call and counts a credit per started minute", () => {
    // 600 audio tokens heard (1 cached), 1,200 spoken, some text.
    const micros = realtimeCostMicros("gpt-realtime-2.1-mini", {
      audioIn: 600,
      audioInCached: 100,
      audioOut: 1200,
      textIn: 1000,
      textInCached: 800,
      textOut: 50,
    });
    // 500×10 + 100×0.3 + 1200×20 + 200×0.6 + 800×0.06 + 50×2.4
    assert.equal(micros, Math.round(5000 + 30 + 24000 + 120 + 48 + 120));
    assert.equal(
      realtimeCostMicros("unknown-model", {
        audioIn: 1,
        audioInCached: 0,
        audioOut: 1,
        textIn: 0,
        textInCached: 0,
        textOut: 0,
      }),
      0,
    );
    assert.deepEqual(
      [realtimeCredits(5), realtimeCredits(60), realtimeCredits(61), realtimeCredits(150)].map((c) => c / 8),
      [1, 1, 2, 3],
    );
  });
});
