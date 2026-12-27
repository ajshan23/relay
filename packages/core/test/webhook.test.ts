import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AutomationDefinition,
  definitionSchema,
  emptyDefinition,
  startedBy,
  type Trigger,
  triggersOverlap,
  validateDefinition,
} from "../src/automations/index";
import { countryOfPhone, phoneCountries, readPhone, showPhone } from "../src/phone";
import { readFormFields, readWebhookBody, webhookPerson, webhookValues } from "../src/webhook";

/* "A webhook arrives": reading what another system sends, phone numbers, and the editor's checks. */

const hook = (o: Partial<Extract<Trigger, { type: "webhook" }>> = {}) => ({
  type: "webhook" as const,
  phonePath: "customer.phone",
  pick: [],
  ...o,
});

describe("phone numbers from other systems", () => {
  it("reads the usual ways of writing one", () => {
    for (const [value, country, want] of [
      ["+971 50 123 4567", undefined, "971501234567"],
      ["00971501234567", undefined, "971501234567"],
      ["971501234567", undefined, "971501234567"],
      [971501234567, undefined, "971501234567"],
      ["050 123 4567", "AE", "971501234567"],
      ["501234567", "AE", "971501234567"],
      ["98470 12345", "IN", "919847012345"],
      ["098470-12345", "IN", "919847012345"],
      // With its country code already, though the setting says India.
      ["919847012345", "IN", "919847012345"],
      ["971501234567", "IN", "971501234567"],
      // An Indian number that happens to begin with 91.
      ["9198470123", "IN", "919198470123"],
      ["(212) 555-2368", "US", "12125552368"],
      ["whatsapp:+447911123456", undefined, "447911123456"],
      ["+971501234567, +971507654321", undefined, "971501234567"],
    ] as const)
      assert.equal(readPhone(value, country), want, `${value} (${country})`);
  });

  it("doesn't guess", () => {
    for (const [value, country] of [
      ["98470 12345", undefined],
      ["", "IN"],
      [null, "IN"],
      ["12", "IN"],
      ["order 9847012345", "IN"],
      ["asha@example.com", "IN"],
      ["123456789012345678901", "IN"],
      [{ a: 1 }, "IN"],
      ["98470 12345", "XX"],
    ] as const)
      assert.equal(readPhone(value, country), null, `${String(value)} (${country})`);
  });

  it("knows countries and shows numbers", () => {
    assert.equal(countryOfPhone("+971 50 123 4567"), "AE");
    assert.equal(countryOfPhone(null), null);
    assert.equal(showPhone("971501234567"), "+971 50 123 4567");
    assert.ok(phoneCountries().some((c) => c.iso === "IN" && c.code === "91"));
  });
});

describe("what arrives", () => {
  it("reads JSON, however it's labelled, and form fields", () => {
    assert.deepEqual(readWebhookBody("application/json", '{"a":1}'), { a: 1 });
    assert.deepEqual(readWebhookBody("text/plain", ' [{"a":1}] '), [{ a: 1 }]);
    assert.deepEqual(readWebhookBody("application/x-www-form-urlencoded", "name=Asha+Rao&phone=%2B97150"), {
      name: "Asha Rao",
      phone: "+97150",
    });
    assert.deepEqual(readWebhookBody(null, "fields[phone][value]=1&fields[name][value]=A&t=x&t=y"), {
      fields: { phone: { value: "1" }, name: { value: "A" } },
      t: "x, y",
    });
  });

  it("refuses what isn't data", () => {
    for (const [type, body] of [
      ["application/json", ""],
      ["application/json", "{oops"],
      ["application/json", '"text"'],
      ["application/json", "a=1"],
      ["text/plain", "hello"],
      ["application/json", "[".repeat(100_000)],
      ["application/json", "[".repeat(60) + "]".repeat(60)],
    ] as const)
      assert.equal(readWebhookBody(type, body), null, body.slice(0, 20));
  });

  it("takes out what the database can't keep, and can't be tricked by names", () => {
    assert.deepEqual(readWebhookBody("application/json", '{"a\\u0000":"x\\u0000y\\ud800"}'), {
      a: "xy\ufffd",
    });
    readFormFields([["__proto__[polluted]", "1"]]);
    readFormFields([["constructor[prototype][polluted]", "1"]]);
    readWebhookBody("application/json", '{"__proto__":{"polluted":1}}');
    assert.equal(({} as { polluted?: unknown }).polluted, undefined);
  });

  it("finds the person and the values", () => {
    const data = {
      customer: { phone: "050 123 4567", name: " Asha " },
      items: [{ n: "Shirt" }, { n: "Shoes" }],
      total: 240.5,
    };
    assert.deepEqual(webhookPerson(hook({ country: "AE", namePath: "customer.name" }), data), {
      phone: "971501234567",
      name: "Asha",
    });
    assert.deepEqual(webhookPerson(hook(), data), { phone: null, reason: "bad_phone" });
    assert.deepEqual(webhookPerson(hook({ phonePath: "phone" }), data), { phone: null, reason: "no_phone" });
    assert.deepEqual(
      webhookValues(
        {
          pick: [
            { name: "items", path: "items[].n" },
            { name: "total", path: "total" },
            { name: "gone", path: "x.y" },
          ],
        },
        data,
      ),
      { items: "Shirt, Shoes", total: 240.5, gone: null },
    );
  });
});

describe("a webhook automation in the editor", () => {
  const def = (trigger: Trigger, text = "Hi"): AutomationDefinition => ({
    ...emptyDefinition(trigger),
    nodes: [{ id: "note", type: "add_note", version: 1, config: { text } }],
    edges: [{ id: "e", source: "trigger", sourceHandle: "next", target: "note" }],
  });
  const codes = (d: AutomationDefinition) => validateDefinition(d).map((i) => `${i.level}:${i.code}`);

  it("saves half-filled, and says what's missing before publishing", () => {
    const half = def(hook({ phonePath: "", pick: [{ name: "", path: "" }] }));
    assert.ok(definitionSchema.safeParse(half).success);
    assert.deepEqual(codes(half), ["error:WEBHOOK_PHONE", "error:WEBHOOK_VALUE"]);
    assert.deepEqual(codes(def(hook())), []);
    const twice = [
      { name: "a", path: "a" },
      { name: "a", path: "b" },
    ];
    assert.deepEqual(codes(def(hook({ pick: twice }))), ["error:WEBHOOK_TWICE"]);
  });

  it("only knows the values that were saved, and only in a webhook automation", () => {
    const pick = [{ name: "order_id", path: "id" }];
    assert.deepEqual(codes(def(hook({ pick }), "{{webhook.order_id}}")), []);
    assert.deepEqual(codes(def(hook({ pick }), "{{webhook.total}}")), ["error:WEBHOOK_MISSING"]);
    assert.deepEqual(codes(def({ type: "run_from_chat" }, "{{webhook.order_id}}")), [
      "error:WEBHOOK_MISSING",
    ]);
  });

  it("warns that a free message may not go out, and never overlaps another", () => {
    const d = def(hook());
    d.nodes = [{ id: "note", type: "send_message", version: 1, config: { text: "Hi", media: null } }];
    assert.ok(codes(d).includes("warning:WINDOW"));
    assert.equal(triggersOverlap(hook(), hook()), null);
  });

  it("says in the history what it started with", () => {
    assert.equal(startedBy({ kind: "webhook" }), "Webhook");
    assert.equal(
      startedBy({ kind: "webhook", data: { order_id: 1001, empty: null } }),
      "Webhook: order id “1001”",
    );
  });
});
