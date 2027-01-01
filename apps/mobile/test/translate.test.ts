import assert from "node:assert/strict";
import { it } from "node:test";
import type { Message } from "@relay/core/inbox-types";
import { languageOf } from "@relay/core/languages";
import { keepChat, lost, readChoice, toTranslate } from "../src/lib/translate-rules";

const m = (id: string, over: Partial<Message> = {}) =>
  ({
    id,
    direction: "inbound",
    type: "text",
    content: { type: "text", text: `words ${id}` },
    ...over,
  }) as Message;

it("asks for a customer's words only, the newest ones, and never twice", () => {
  const messages = [
    m("1"),
    m("2"),
    m("3", { direction: "outbound" }),
    m("4", { content: { text: "ok", translations: { en: { text: null, language: "English" } } } }),
    m("5", { content: { text: "🙏" } }),
    m("6", { type: "call", content: { text: "x" } }),
    m("7", { type: "audio", content: { transcript: "said aloud" } }),
  ];
  assert.deepEqual(toTranslate(messages, "en", new Set(), 20), ["1", "2", "7"]);
  assert.deepEqual(toTranslate(messages, "en", new Set(), 2), ["2", "7"]);
  assert.deepEqual(toTranslate(messages, "en", new Set(["en:2"]), 20), ["1", "7"]);
  // Another language is another question.
  assert.deepEqual(toTranslate(messages, "hi", new Set(["en:2"]), 20), ["1", "2", "4", "7"]);
});

it("remembers the chats, the newest forty, and survives nonsense", () => {
  assert.deepEqual(readChoice(null, "ml"), { to: "ml", chats: [] });
  assert.deepEqual(readChoice("{oops", "en"), { to: "en", chats: [] });
  assert.deepEqual(readChoice('{"to":"xx","chats":["a",1]}', "en"), { to: "en", chats: ["a"] });
  let chats: string[] = [];
  for (let i = 0; i < 50; i++) chats = keepChat(chats, `c${i}`, true);
  assert.equal(chats.length, 40);
  assert.ok(chats.includes("c49") && !chats.includes("c0"));
  assert.deepEqual(keepChat(["a", "b"], "a", false), ["b"]);
});

it("starts with the phone's language when it's one of ours", () => {
  assert.equal(languageOf("ml-IN"), "ml");
  assert.equal(languageOf("en-US"), "en");
  assert.equal(languageOf("sv-SE"), "en");
});

it("puts back what an older answer wiped out, and nothing else", () => {
  const bare = (id: string, translations?: object) =>
    ({ id, content: { translations } }) as unknown as Message;
  const one = { text: "Hello", language: "ml" };
  const got = new Map([
    ["en:a", one],
    ["en:b", one],
    ["hi:c", one],
  ]);
  assert.deepEqual(lost([bare("a"), bare("b", { en: one }), bare("c"), bare("d")], "en", got), { a: one });
});
