import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { realtimeCostMicros, realtimeCredits, realtimeSession, voicePrompt } from "../src/voice";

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
