import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type ChatLessonLine,
  checkAnswer,
  exchangesIn,
  groupSimilar,
  ownDetails,
  questionsIn,
  saysOtherwise,
  topicsFrom,
  withoutAutomatic,
  withoutPersonal,
} from "../src/chat-lessons";

const T0 = Date.UTC(2026, 11, 1, 9);
/** "c 0 text": who, seconds from the start, what. */
const lines = (...rows: [ChatLessonLine["from"], number, string][]): ChatLessonLine[] =>
  rows.map(([from, s, text]) => ({ from, text, at: new Date(T0 + s * 1000) }));
const none = { phones: new Set<string>(), emails: new Set<string>(), links: new Set<string>() };

describe("what a customer asks", () => {
  it("drops greetings and thanks, and splits two questions", () => {
    assert.deepEqual(questionsIn("Hi! Where are you located? and cleaning price"), [
      "Where are you located",
      "and cleaning price",
    ]);
    for (const nothing of ["Hi", "ok thanks", "Thank you so much!", "👍", "السلام عليكم", "شكرا", "12:30"])
      assert.deepEqual(questionsIn(nothing), [], nothing);
    assert.deepEqual(questionsIn("كم سعر تنظيف الاسنان؟"), ["كم سعر تنظيف الاسنان"]);
  });
});

describe("questions a person answered", () => {
  it("pairs what was asked with everything the person wrote next", () => {
    const got = exchangesIn(
      "a",
      lines(
        ["customer", 0, "Hi"],
        ["customer", 5, "how much is cleaning?"],
        ["team", 60, "It's AED 300"],
        ["team", 70, "with polishing"],
        ["customer", 90, "ok thanks"],
        ["team", 95, "Welcome"],
      ),
    );
    assert.deepEqual(
      got.map((e) => [e.question, e.answer]),
      [["how much is cleaning", "It's AED 300\nwith polishing"]],
    );
  });

  it("learns nothing from machines, late replies or empty words", () => {
    const ask: [ChatLessonLine["from"], number, string] = ["customer", 0, "do you open on friday?"];
    for (const next of [
      ["other", 10, "We open at 2 pm"],
      ["team", 25 * 3600, "Yes from 2 pm to 9 pm"],
      ["team", 10, "ok"],
      ["team", 10, "Good morning"],
    ] as [ChatLessonLine["from"], number, string][])
      assert.deepEqual(exchangesIn("a", lines(ask, next)), [], next[2]);
    // A reply after an automatic one still isn't paired with a photo or voice note in between.
    assert.deepEqual(
      exchangesIn("a", lines(ask, ["other", 20, ""], ["team", 40, "That one is AED 900"])),
      [],
    );
  });

  it("ignores the phone app's own greeting but keeps a saved reply a person sends", () => {
    const hello = "Thank you for contacting us! We'll reply soon.";
    const list = "Cleaning is AED 300, whitening AED 900";
    const chats = ["a", "b", "c", "d"].map((chatId) => ({
      chatId,
      lines: lines(["customer", 0, "how much is cleaning?"], ["team", 1, hello], ["team", 90, list]),
    }));
    const got = withoutAutomatic(chats).flatMap((c) => exchangesIn(c.chatId, c.lines));
    assert.deepEqual([...new Set(got.map((e) => e.answer))], [list]);
    assert.equal(got.length, 4);
  });
});

describe("taking out personal details", () => {
  const hide = (text: string, names: string[] = [], known = none) => withoutPersonal(text, names, known);

  it("hides numbers, emails, private links and names, in any script", () => {
    assert.equal(
      hide("Hi Sara, call +971 50 123 4567 or sara.a@mail.com", ["Sara Ahmed"]),
      "Hi [name], call [number] or [email]",
    );
    assert.equal(hide("رقمي ٠٥٠١٢٣٤٥٦٧ يا محمد", ["محمد"]), "رقمي [number] يا [name]");
    assert.equal(hide("card 4111 1111 1111 1111"), "card [number]");
    assert.equal(hide("(050) 123-4567 ok"), "[number] ok");
    assert.equal(hide("Pay here https://pay.example/inv/99123456"), "Pay here [link]");
    assert.equal(hide("Sara Ahmed and SARA", ["Sara Ahmed"]), "[name] and [name]");
  });

  it("keeps prices, times and words that only contain a name", () => {
    for (const text of [
      "Cleaning is AED 1,500 or 2,000",
      "Open 10.00-22.00 every day",
      "from 9:30 am to 21:00",
      "AED 1500\n2500 for whitening",
      "Mayor street, 2nd floor",
    ])
      assert.equal(hide(text, ["May", "Mr"]), text);
  });

  it("keeps what the team gives to everyone, and only that", () => {
    const say = (chatId: string, text: string) => ({ chatId, lines: lines(["team", 0, text]) });
    const map = "https://maps.app.goo.gl/x1";
    const known = ownDetails(
      [
        ...["a", "b", "c"].map((id) => say(id, `Call 04 555 0111 or see ${map}.`)),
        say("d", "Your driver is 055 987 6543, invoice https://pay.example/1"),
        say("e", "Your driver is 055 987 6543"),
      ],
      ["+971 4 555 0100"],
    );
    assert.equal(
      hide(`+97145550100, 045550111, ${map}, 055 987 6543, https://pay.example/1`, [], known),
      `+97145550100, 045550111, ${map}, [number], [link]`,
    );
  });

  it("stays quick on text built to be slow", () => {
    const started = Date.now();
    for (const bad of ["1 ".repeat(50_000), "a.".repeat(50_000), "a@".repeat(50_000), "(".repeat(100_000)]) {
      hide(bad, ["Sara"]);
      questionsIn(bad);
    }
    assert.ok(Date.now() - started < 3_000, `took ${Date.now() - started} ms`);
  });
});

describe("counting and checking", () => {
  it("counts chats, not messages, and uses each group once", async () => {
    const chat = ["a", "a", "b", "c", "d", "d"];
    const of = (i: number) => chat[i] as string;
    const groups = await groupSimilar(
      [
        [1, 0],
        [1, 0.1],
        [0.9, 0.1],
        [1, 0],
        [0, 1],
        [0, 1],
      ],
      of,
    );
    assert.deepEqual(
      groups.map((g) => [g.members, g.chats]),
      [
        [[0, 1, 2, 3], 3],
        [[4, 5], 1],
      ],
    );
    const topic = (question: string, ids: number[], sameForEveryone = true) => ({
      question,
      groups: ids,
      sameForEveryone,
    });
    const topics = topicsFrom(
      {
        topics: [
          topic("my own booking?", [1], false),
          topic("how much is cleaning?", [1, 1, 9]),
          topic("Again?", [2, 1]),
        ],
      },
      groups,
      of,
    );
    // Group 1 went to the first topic that claimed it, which isn't for everyone; the rest is too rare.
    assert.deepEqual(topics, []);
    const ok = topicsFrom({ topics: [topic("how much is cleaning?", [1, 1, 9])] }, groups, of);
    assert.deepEqual(
      ok.map((t) => [t.question, t.chats]),
      [["How much is cleaning?", 3]],
    );
  });

  const now = new Date(T0);
  const reply = (answer: string, daysAgo: number) => ({ answer, at: new Date(T0 - daysAgo * 86_400_000) });
  const say = (answer: string, from: number[], varies = false) => ({ topic: 1, answer, from, varies });

  it("drops an answer with a number, link or person nobody meant", () => {
    const replies = [reply("Cleaning is AED 300 https://a.example/x", 2)];
    assert.equal(checkAnswer(say("Cleaning is AED 350", [1]), replies, now), null);
    assert.equal(checkAnswer(say("Cleaning is AED 300", []), replies, now), null);
    assert.equal(checkAnswer(say("See https://b.example", [1]), replies, now), null);
    assert.equal(checkAnswer(say("Ask [name], AED 300", [1]), replies, now), null);
    assert.equal(checkAnswer(say("", [1]), replies, now), null);
    assert.deepEqual(checkAnswer(say("Cleaning is AED 300", [1]), replies, now)?.flags, []);
  });

  it("flags an old price and one that isn't the newest", () => {
    const changed = [reply("It's 300 now", 5), reply("It's 250", 40), reply("250 dhs", 50)];
    assert.deepEqual(checkAnswer(say("It's 250", [2, 3]), changed, now)?.flags, ["varies"]);
    assert.deepEqual(checkAnswer(say("It's 300", [1]), changed, now)?.flags, []);
    assert.deepEqual(checkAnswer(say("It's 90", [1]), [reply("It's 90", 120)], now)?.flags, ["old"]);
    // Nothing in it can go out of date by itself.
    assert.deepEqual(
      checkAnswer(say("In the basement", [1]), [reply("In the basement", 170)], now)?.flags,
      [],
    );
  });

  it("knows when the agent says another price", () => {
    assert.equal(saysOtherwise("AED 300", "It's AED 250"), true);
    assert.equal(saysOtherwise("AED 300 with polishing", "300 dirhams"), false);
    assert.equal(saysOtherwise("In the basement", "It costs 10"), false);
  });
});
