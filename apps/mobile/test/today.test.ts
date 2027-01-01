import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { change, duration, percent, periodLabel, since } from "@relay/core/numbers";
import type { TodayChat } from "../src/lib/today";
import { greeting, listCount, whyHere } from "../src/lib/today-words";

const chat = (over: Partial<TodayChat> = {}) =>
  ({ status: "open", agentName: null, handoffReason: null, ...over }) as TodayChat;

it("greets by the time of day and the first name", () => {
  assert.equal(greeting("Asha Nair", 9), "Good morning, Asha");
  assert.equal(greeting(undefined, 13), "Good afternoon");
  assert.equal(greeting("Ben", 18), "Good evening, Ben");
});

it("says why a chat is in a list", () => {
  assert.equal(whyHere(chat(), "waiting"), "No reply yet");
  assert.equal(
    whyHere(chat({ handoffReason: "pain after a treatment" }), "waiting"),
    "Pain after a treatment",
  );
  assert.equal(whyHere(chat({ agentName: "Mira" }), "handling"), "Mira is answering");
  assert.equal(whyHere(chat({ status: "closed" }), "handled"), "Closed");
  assert.equal(whyHere(chat(), "handled"), "The AI agent answered");
});

it("doesn't pretend to know more than a full list", () => {
  assert.equal(listCount(7), "7");
  assert.equal(listCount(100), "100+");
});

describe("numbers in plain words, as on the website", () => {
  it("say how long and how much", () => {
    assert.equal(duration(45), "45 s");
    assert.equal(duration(12_000), "3 h 20 min");
    assert.equal(duration(null), "—");
    assert.equal(since("2027-01-01T10:00:00Z", Date.parse("2027-01-01T10:12:00Z")), "12 min");
    assert.equal(percent(1, 8), "13%");
    assert.equal(percent(1, 0), "—");
    assert.equal(periodLabel("2026-12-28", "2027-01-01"), "28 Dec – 1 Jan 2027");
  });
  it("say which way is good", () => {
    assert.equal(change(20, 10)?.trend, "up");
    assert.equal(change(20, 10, { better: "down" })?.trend, "down");
    assert.equal(change(0, 0)?.trend, "flat");
    assert.equal(change(5, null), null);
  });
});
