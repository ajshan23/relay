import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationDetail, Message } from "@relay/core/inbox-types";
import { type Chat, setReaction } from "../src/lib/chat-cache";
import { canSendTemplate, quoteWords, replyLock } from "../src/lib/message-words";
import { snoozeChoices, snoozeDays, snoozeTimes, whenLabel } from "../src/lib/snooze";

const message = (id: string, over: Partial<Message> = {}) =>
  ({
    id,
    direction: "inbound",
    type: "text",
    content: { type: "text", text: "hi" },
    reactions: [],
    sentAt: "2027-01-01T10:00:00.000Z",
    ...over,
  }) as unknown as Message;

describe("reacting", () => {
  const chat: Chat = {
    pages: [
      {
        messages: [message("a", { reactions: [{ emoji: "🙏", by: "Priya" }] }), message("b")],
        nextBefore: null,
      },
    ],
    pageParams: [null],
  };
  const of = (c: Chat, id: string) =>
    c.pages[0]?.messages.find((m) => m.id === id)?.reactions.map((r) => r.emoji);
  it("has one of ours per message and leaves the customer's alone", () => {
    const once = setReaction(chat, "a", "👍");
    assert.deepEqual(of(once, "a"), ["🙏", "👍"]);
    const twice = setReaction(once, "a", "❤️");
    assert.deepEqual(of(twice, "a"), ["🙏", "❤️"]);
    assert.deepEqual(of(setReaction(twice, "a", ""), "a"), ["🙏"]);
    assert.deepEqual(of(twice, "b"), []);
  });
});

describe("a closed reply window", () => {
  const detail = (templates: boolean, over = {}) =>
    ({
      canWork: true,
      conversation: { kind: "direct", windowExpiresAt: "2026-12-30T10:00:00.000Z" },
      channel: { status: "active" },
      capabilities: { replyWindowHours: 24, templates, outboundTypes: ["text", "template"] },
      ...over,
    }) as unknown as ConversationDetail;
  const now = Date.parse("2027-01-01T10:00:00.000Z");
  it("offers a template where the channel has them", () => {
    assert.match(replyLock(detail(true), now) ?? "", /Send a template; once they answer/);
    assert.equal(canSendTemplate(detail(true)), true);
  });
  it("says to wait where it doesn't", () => {
    assert.match(replyLock(detail(false), now) ?? "", /once they do\.$/);
    assert.equal(canSendTemplate(detail(false)), false);
    assert.equal(canSendTemplate(detail(true, { canWork: false })), false);
  });
});

it("quotes a message in one line", () => {
  assert.equal(quoteWords(message("a")), "hi");
  assert.equal(quoteWords(message("a", { type: "image", content: { type: "image" } })), "Photo");
});

describe("snoozing", () => {
  const friday = new Date(2027, 0, 1, 14, 10);
  it("offers later today, tomorrow at nine and next Monday", () => {
    const [later, tomorrow, monday] = snoozeChoices(friday);
    assert.equal(later?.at.getHours(), 17);
    assert.deepEqual([tomorrow?.at.getDate(), tomorrow?.at.getHours()], [2, 9]);
    assert.deepEqual([monday?.at.getDay(), monday?.at.getDate()], [1, 4]);
  });
  it("has no later today late in the evening, and a Monday's next week is a week on", () => {
    assert.deepEqual(
      snoozeChoices(new Date(2027, 0, 1, 22)).map((c) => c.label),
      ["Tomorrow", "Next week"],
    );
    assert.equal(
      snoozeChoices(new Date(2027, 0, 4, 10))
        .at(-1)
        ?.at.getDate(),
      11,
    );
  });
  it("offers only times still to come", () => {
    const [today, tomorrow] = snoozeDays(friday);
    assert.equal(
      snoozeTimes(today?.date as Date, friday)[0]?.at.getTime(),
      new Date(2027, 0, 1, 14, 30).getTime(),
    );
    assert.equal(snoozeTimes(tomorrow?.date as Date, friday).length, 36);
  });
  it("says when in few words", () => {
    assert.doesNotMatch(whenLabel(new Date(2027, 0, 1, 17).toISOString(), friday), /tomorrow|Jan/);
    assert.match(whenLabel(new Date(2027, 0, 2, 9).toISOString(), friday), /^tomorrow, 9/);
    assert.match(whenLabel(new Date(2027, 0, 5, 9).toISOString(), friday), /5/);
  });
});
