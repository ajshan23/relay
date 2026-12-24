import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { offerOptions, type StarterBusiness, starters, validateDefinition } from "../src/automations";
import {
  type BusinessFirstDay,
  furthest,
  howFar,
  morningDue,
  nobodysAddress,
  reminderDue,
  setupStage,
} from "../src/first-day";
import {
  readRelayUnsubscribeToken,
  readUnsubscribeToken,
  relayUnsubscribeToken,
  unsubscribeToken,
} from "../src/unsubscribe";

const at = (s: string) => new Date(s);

describe("the morning email", () => {
  const first = at("2026-12-20T18:30:00Z"); // 22:30 in Dubai, already the 21st in Kolkata
  it("goes the morning after, by the business's own clock", () => {
    assert.equal(morningDue(first, "Asia/Dubai", at("2026-12-20T19:00:00Z")), false, "the same evening");
    assert.equal(morningDue(first, "Asia/Dubai", at("2026-12-21T03:59:00Z")), false, "7:59");
    assert.equal(morningDue(first, "Asia/Dubai", at("2026-12-21T04:00:00Z")), true, "8:00");
    assert.equal(morningDue(first, "Asia/Dubai", at("2026-12-21T10:00:00Z")), false, "14:00 is too late");
    assert.equal(morningDue(first, "Asia/Dubai", at("2026-12-22T05:00:00Z")), false, "two days later");
    assert.equal(morningDue(first, "Asia/Kolkata", at("2026-12-21T05:00:00Z")), false, "still the first day");
    assert.equal(morningDue(first, "Asia/Kolkata", at("2026-12-22T03:00:00Z")), true);
  });
});

describe("the reminder", () => {
  const joined = at("2026-12-20T08:00:00Z");
  const due = (last: string, now: string, j = joined) =>
    reminderDue({ joined: j, last: at(last), now: at(now) }, "Asia/Dubai");
  it("waits most of a day, goes in working hours, and gives up after a few days", () => {
    assert.equal(due("2026-12-20T08:00:00Z", "2026-12-20T12:00:00Z"), false, "the same day");
    assert.equal(due("2026-12-20T08:00:00Z", "2026-12-21T05:00:00Z"), false, "9:00 is early");
    assert.equal(due("2026-12-20T08:00:00Z", "2026-12-21T06:00:00Z"), true, "10:00");
    assert.equal(due("2026-12-20T20:00:00Z", "2026-12-21T07:00:00Z"), false, "busy last night");
    assert.equal(due("2026-12-20T08:00:00Z", "2026-12-21T14:00:00Z"), false, "18:00 is late");
    assert.equal(due("2026-12-20T08:00:00Z", "2026-12-26T08:00:00Z"), false, "long gone");
    assert.equal(due("2026-12-20T08:00:00Z", "2026-12-21T08:00:00Z", at("2026-11-01T00:00:00Z")), false);
  });
  it("names the one next step, or nothing", () => {
    const s = (steps: object, whatsapp: boolean, ...agents: ("draft" | "testing" | "live" | "paused")[]) =>
      setupStage({ steps, whatsapp, agents });
    assert.equal(s({}, false), "learn");
    assert.equal(s({ learned: 1 }, false, "draft"), "connect");
    assert.equal(s({ tried: 1 }, false, "draft"), "connect");
    assert.equal(s({ learned: 1 }, true, "draft"), "test");
    assert.equal(s({ learned: 1 }, true, "testing"), "choose");
    assert.equal(s({ learned: 1 }, false, "live"), "connect");
    assert.equal(s({ learned: 1 }, true, "live"), null);
    assert.equal(s({ learned: 1 }, false, "paused"), null, "paused is a choice");
    assert.equal(s({}, true), null, "uses the inbox without an agent");
  });
  it("never goes to an address that is nobody's", () => {
    for (const a of ["owner@lumen.test", "a@example.com", "a@b.example", "a@localhost"])
      assert.equal(nobodysAddress(a), true, a);
    for (const a of ["sara@lumen.com", "a@testing.com", "a@test.io", "a@myexample.com"])
      assert.equal(nobodysAddress(a), false, a);
  });
});

describe("Relay's own unsubscribe links", () => {
  const secret = "s".repeat(40);
  it("name a user, can't be made up, and aren't taken for a customer's", () => {
    const t = relayUnsubscribeToken(secret, "usr_1");
    assert.equal(readRelayUnsubscribeToken(secret, t), "usr_1");
    assert.equal(readRelayUnsubscribeToken("x".repeat(40), t), null);
    assert.equal(readRelayUnsubscribeToken(secret, `${t.slice(0, -1)}${t.endsWith("A") ? "B" : "A"}`), null);
    const customer = unsubscribeToken(secret, { contactId: "ct_1", channelAccountId: "ch_1" });
    assert.equal(readRelayUnsubscribeToken(secret, customer), null);
    assert.ok(readUnsubscribeToken(secret, customer));
  });
});

describe("how far businesses get", () => {
  const b = (steps: BusinessFirstDay["steps"]): BusinessFirstDay => ({
    joinedAt: "2026-12-24T10:00:00.000Z",
    steps,
  });
  it("counts who reached each step and the typical time", () => {
    const all = [
      b({}),
      b({ learned: "2026-12-24T10:01:00.000Z", tried: "2026-12-24T10:02:00.000Z" }),
      b({ learned: "2026-12-24T10:03:00.000Z", live: "2026-12-24T12:00:00.000Z" }),
    ];
    const rows = Object.fromEntries(howFar(all).map((r) => [r.step, [r.reached, r.typicalMs]]));
    assert.deepEqual(rows.joined, [3, 0]);
    assert.deepEqual(rows.learned, [2, 120_000]);
    assert.deepEqual(rows.tried, [1, 120_000]);
    assert.deepEqual(rows.whatsapp_connected, [0, null]);
    assert.deepEqual(rows.live, [1, 7_200_000]);
    assert.deepEqual(
      all.map((x) => furthest(x).step),
      ["joined", "tried", "live"],
    );
    assert.equal(howFar([])[0]?.reached, 0);
  });
});

describe("ready-made automations filled in for a business", () => {
  const lumen: StarterBusiness = {
    name: "Lumen Dental",
    sells: "service",
    offers: ["Teeth cleaning", "Teeth whitening (1 hour)", "Invisalign", "Professional composite bonding"],
    agentId: "agt_1",
  };
  const build = (id: string, business: StarterBusiness) =>
    starters.find((s) => s.id === id)?.build({ timezone: "Asia/Dubai", business });
  const every = (b: StarterBusiness) => ["ad_lead", "feedback"].map((id) => build(id, b));

  it("offers what fits on WhatsApp's buttons and lists, and never half a word", () => {
    assert.deepEqual(offerOptions(lumen.offers), [
      "Teeth cleaning",
      "Teeth whitening",
      "Invisalign",
      "Something else",
    ]);
    assert.deepEqual(offerOptions(["Teeth cleaning", "Teeth Cleaning"]), [
      "Teeth cleaning",
      "Something else",
    ]);
    // Three options are buttons: 20 characters, not 24.
    assert.deepEqual(offerOptions(["Laser hair removal 123", "Facial"]), ["Facial", "Something else"]);
    assert.deepEqual(offerOptions(["Something else", ""]), []);
    assert.equal(offerOptions(["A1", "B2", "C3", "D4", "E5", "F6", "G7"]).length, 6);
  });

  it("can be switched on as they are: no problems, no surprises, no example words", () => {
    const names = ["Lumen Dental", "Sara's {{contact.phone}} Café", "مركز لومن"];
    for (const name of names)
      for (const offers of [lumen.offers, ["Facial"], [], ["{{answers.secret}}", "x".repeat(300)]])
        for (const agentId of ["agt_1", null])
          for (const sells of ["service", "product", "menu_item", null] as const)
            for (const def of every({ name, offers, agentId, sells })) {
              assert.ok(def);
              // WhatsApp's 24 hours, for the one the team starts by hand: said on its card.
              const issues = validateDefinition(def).filter(
                (i) => !(i.code === "WINDOW" && def.trigger.type === "run_from_chat"),
              );
              assert.deepEqual(issues, [], `${name} ${offers[0]?.slice(0, 20)} ${agentId}`);
              const text = JSON.stringify(def);
              assert.ok(!/Product A|…"|\{\{contact\.phone|\{\{answers\.secret/.test(text), text);
            }
  });

  it("hands people from an ad to the live agent, else to the team", () => {
    const types = (b: StarterBusiness) => build("ad_lead", b)?.nodes.map((n) => n.type) ?? [];
    assert.ok(types(lumen).includes("hand_to_ai") && !types(lumen).includes("handoff"));
    const team = types({ ...lumen, agentId: null });
    assert.ok(team.includes("handoff") && !team.includes("hand_to_ai"));
  });

  it("keeps the examples for a business nothing is known about", () => {
    assert.ok(JSON.stringify(starters[1]?.build({ timezone: "UTC" })).includes("Product A"));
  });
});
