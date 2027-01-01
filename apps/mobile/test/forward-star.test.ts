import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Message } from "@relay/core/inbox-types";
import { type Chat, setStar } from "../src/lib/chat-cache";
import { plainWords, withoutMarks } from "../src/lib/formatted-text";
import { canForward, filesIn, wordsOf } from "../src/lib/message-words";

const message = (over: Partial<Message> = {}) =>
  ({ id: "a", type: "text", content: { text: "hi" }, attachments: [], reactions: [], ...over }) as Message;
const file = (status: string) => [{ id: "f", status }] as unknown as Message["attachments"];

describe("what can be sent on", () => {
  it("is words, and files that are here", () => {
    assert.equal(canForward(message()), true);
    assert.equal(canForward(message({ type: "image", content: {}, attachments: file("stored") })), true);
    assert.equal(canForward(message({ type: "image", content: {}, attachments: file("pending") })), false);
    assert.equal(canForward(message({ type: "location", content: {} })), false);
  });
  it("is never a note, a call or something still on its way", () => {
    assert.equal(canForward(message({ type: "note" })), false);
    assert.equal(canForward(message({ type: "call" })), false);
    assert.equal(canForward(message({ pending: true })), false);
  });
  it("takes a photo's own words along", () => {
    const photo = message({
      type: "image",
      content: { media: { caption: "x-ray" } },
      attachments: file("stored"),
    });
    assert.equal(wordsOf(photo), "x-ray");
    assert.equal(filesIn(photo)[0]?.id, "f");
  });
  it("is an email with all its files, or not at all", () => {
    const named = (status: string) => ({ id: status, status, fileName: "a.pdf" });
    const inside = { id: "logo", status: "stored", fileName: null };
    const email = (...files: object[]) =>
      message({ type: "email", attachments: files as unknown as Message["attachments"] });
    const both = email(named("stored"), named("stored"), inside);
    assert.equal(canForward(both), true);
    assert.equal(filesIn(both).length, 2);
    assert.equal(canForward(email(named("stored"), named("failed"))), false);
  });
});

describe("words without WhatsApp's marks", () => {
  it("keep their lines in an email, and fit on one in a list", () => {
    const said = "Our *new clinic*\nopens _Monday_ at 9 * 5";
    assert.equal(withoutMarks(said), "Our new clinic\nopens Monday at 9 * 5");
    assert.equal(plainWords(said), "Our new clinic opens Monday at 9 * 5");
  });
});

describe("starring", () => {
  it("changes that message only", () => {
    const chat: Chat = {
      pages: [{ messages: [message(), message({ id: "b" })], nextBefore: null }],
      pageParams: [null],
    };
    const on = setStar(chat, "a", true);
    assert.deepEqual(
      on.pages[0]?.messages.map((m) => !!m.starred),
      [true, false],
    );
    assert.deepEqual(
      setStar(on, "a", false).pages[0]?.messages.map((m) => !!m.starred),
      [false, false],
    );
  });
});
