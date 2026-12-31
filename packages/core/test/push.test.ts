import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultPushSettings, howToTell, isQuiet, pushTokenPattern, pushWords } from "../src/push";

const at = (iso: string) => new Date(iso);
const night = { quiet: { from: 22 * 60, to: 7 * 60 }, timezone: "Asia/Kolkata" };

describe("Quiet hours", () => {
  it("go by the phone's clock, over midnight too", () => {
    assert.equal(isQuiet(night, at("2027-01-05T16:29:00Z")), false); // 21:59 in Kochi
    assert.equal(isQuiet(night, at("2027-01-05T16:30:00Z")), true); // 22:00
    assert.equal(isQuiet(night, at("2027-01-05T22:00:00Z")), true); // 03:30
    assert.equal(isQuiet(night, at("2027-01-06T01:30:00Z")), false); // 07:00
  });
  it("within one day, none at all, and in a zone nobody knows", () => {
    const lunch = { quiet: { from: 13 * 60, to: 14 * 60 }, timezone: "UTC" };
    assert.equal(isQuiet(lunch, at("2027-01-05T13:30:00Z")), true);
    assert.equal(isQuiet(lunch, at("2027-01-05T14:00:00Z")), false);
    assert.equal(isQuiet({ quiet: null, timezone: "UTC" }, at("2027-01-05T03:00:00Z")), false);
    assert.equal(isQuiet({ ...lunch, timezone: "Mars/Base" }, at("2027-01-05T13:30:00Z")), true);
  });
});

describe("What a phone hears", () => {
  const noon = at("2027-01-05T12:00:00Z");
  const message = { why: "message", messageId: "m1" } as const;
  const needed = { why: "needed", messageId: "m1" } as const;
  const handoff = { why: "needed", messageId: null } as const;
  const tell = (over: object, news: typeof message | typeof needed | typeof handoff) =>
    howToTell({ ...defaultPushSettings, ...over }, news, "b1", noon);

  it("every message once, or only what the team must answer", () => {
    assert.equal(tell({}, message), "sound");
    assert.equal(tell({}, needed), null); // told already as a message
    assert.equal(tell({}, handoff), "sound");
    assert.equal(tell({ when: "needed" }, message), null);
    assert.equal(tell({ when: "needed" }, needed), "sound");
    assert.equal(tell({ when: "needed" }, handoff), "sound");
  });
  it("nothing when off or the branch is muted, no sound in quiet hours", () => {
    assert.equal(tell({ when: "off" }, handoff), null);
    assert.equal(tell({ mutedBranchIds: ["b1"] }, message), null);
    assert.equal(tell({ mutedBranchIds: ["b2"] }, message), "sound");
    assert.equal(tell({ quiet: { from: 0, to: 1439 } }, message), "silent");
  });
});

describe("The words", () => {
  const chat = { title: "Fatima", kind: "direct", agentName: "Mira", reason: null, showText: true } as const;
  const text = { type: "text", text: "It hurts a lot", direction: "inbound", senderName: null } as const;
  it("say who and what, or only that they wrote", () => {
    assert.deepEqual(pushWords({ ...chat, preview: text }), { title: "Fatima", body: "It hurts a lot" });
    assert.equal(
      pushWords({ ...chat, preview: { ...text, type: "audio", text: null } }).body,
      "Voice message",
    );
    assert.equal(pushWords({ ...chat, preview: text, showText: false }).body, "New message");
    const group = { ...chat, kind: "group", preview: { ...text, senderName: "Omar" } } as const;
    assert.equal(pushWords(group).body, "Omar: It hurts a lot");
  });
  it("say why the AI agent handed over, unless the words are hidden", () => {
    const over = { ...chat, preview: null, reason: "Pain after a treatment" };
    assert.deepEqual(pushWords(over), {
      title: "Fatima needs you: pain after a treatment",
      body: "Mira handed this chat to the team.",
    });
    assert.equal(pushWords({ ...over, showText: false }).title, "Fatima needs you");
  });
});

it("knows a phone's address", () => {
  assert.ok(pushTokenPattern.test("ExponentPushToken[abcDEF123-_4567890]"));
  assert.ok(!pushTokenPattern.test("https://evil.example/ExponentPushToken[abcDEF1234567890]"));
});
