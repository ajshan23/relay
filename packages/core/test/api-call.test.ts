import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  apiCallValue,
  apiOrigin,
  buildApiRequest,
  type CallApiConfig,
  callApiSchema,
  emptyDefinition,
  jsonBodyProblem,
  nodeSpecs,
  pickNameFor,
  readAnswerPart,
  type VariableScope,
  validateDefinition,
} from "../src/automations/index";
import { HttpCallError, sendHttpCall } from "../src/http-call";

/* "Call an API": filling in the request, reading the answer, the editor's checks, and the call itself. */

const scope: VariableScope = {
  contact: { name: 'Asha "A" Rao\nnew line', phone: "971500000000" },
  trigger: { text: "" },
  answers: { order: "A 1/2?x=1&y", people: "2", code: "007" },
  values: { dist: { text: "4 km", km: 4.2 } },
  chat: {},
  business: { name: "Lumen" },
};
const call = (c: Partial<CallApiConfig>): CallApiConfig =>
  callApiSchema.parse({ ...nodeSpecs.call_api.defaults(), url: "https://shop.example.com/orders", ...c });

describe("the request", () => {
  it("keeps a value inside its place in the address, query, headers and form", () => {
    const r = buildApiRequest(
      call({
        method: "POST",
        url: "https://shop.example.com/orders/{{answers.order}}?from=wa",
        query: [
          { key: "phone", value: "+{{contact.phone}}" },
          { key: "empty", value: "{{answers.none}}" },
        ],
        headers: [{ key: "X-Name", value: "{{contact.name}}" }],
        bodyType: "form",
        form: [{ key: "note", value: "{{answers.order}}" }],
      }),
      scope,
    );
    assert.equal(
      r.url,
      "https://shop.example.com/orders/A%201%2F2%3Fx%3D1%26y?from=wa&phone=%2B971500000000",
    );
    assert.equal(r.headers["x-name"], 'Asha "A" Rao new line');
    assert.equal(r.body, "note=A+1%2F2%3Fx%3D1%26y");
    assert.equal(r.headers["content-type"], "application/x-www-form-urlencoded");
  });

  it("fills JSON so no value can break it, and reads numbers without quotes", () => {
    const body = `{ "name": "{{contact.name}}", "people": {{answers.people}}, "km": {{values.dist.km}},
      "code": {{answers.code}}, "none": {{answers.none}}, "size": {{answers.none|3}}, "city": "{{contact.city|Dubai}}" }`;
    const r = buildApiRequest(call({ method: "POST", bodyType: "json", body }), scope);
    assert.deepEqual(JSON.parse(r.body ?? ""), {
      name: 'Asha "A" Rao\nnew line',
      people: 2,
      km: 4.2,
      // A leading zero isn't a number: it stays the text it was.
      code: "007",
      none: null,
      size: 3,
      city: "Dubai",
    });
  });

  it("sends no body when looking something up", () => {
    assert.equal(buildApiRequest(call({ bodyType: "json", body: '{"a":1}' }), scope).body, undefined);
  });

  it("says when JSON is wrong before anything is sent", () => {
    assert.equal(jsonBodyProblem('{"a": {{answers.people}}, "b": "{{contact.name}}"}'), null);
    assert.match(jsonBodyProblem('{"a": 1,}') ?? "", /isn't valid JSON/);
    assert.match(jsonBodyProblem(" ") ?? "", /Write the JSON/);
  });

  it("needs a website that isn't a value", () => {
    for (const url of [
      "",
      "shop.example.com",
      "https://{{answers.site}}/x",
      "https://a{{contact.name}}.com/x",
    ])
      assert.ok(!callApiSchema.safeParse({ ...call({}), url }).success, url);
    assert.equal(apiOrigin("https://API.Example.com:8443/a?b"), "https://api.example.com:8443");
    assert.equal(apiOrigin("https://user:pass@example.com/a"), null);
  });
});

describe("the answer", () => {
  const answer = {
    order: { status: "shipped", total: 120.5, paid: true, note: null },
    items: [{ name: "Shirt" }, { name: "Shoes" }],
    tags: ["a", "b"],
  };

  it("reads parts by path, one entry or all of them", () => {
    const read = (path: string) => readAnswerPart(answer, path);
    assert.equal(read("order.status"), "shipped");
    assert.equal(read("$.order.total"), 120.5);
    assert.equal(read("order.paid"), "true");
    assert.equal(read("items[1].name"), "Shoes");
    assert.equal(read("items[].name"), "Shirt, Shoes");
    assert.equal(read("tags[]"), "a, b");
    assert.equal(read("items[0]"), '{"name":"Shirt"}');
    assert.equal(readAnswerPart([{ id: 7 }], "[0].id"), 7);
    assert.equal(readAnswerPart("just text", "$"), "just text");
    for (const p of ["order.note", "order.nope.x", "items[9].name", "order.constructor", "__proto__"])
      assert.equal(read(p), null, p);
  });

  it("keeps what was picked, the status, and why it failed", () => {
    const pick = [{ name: "status", path: "order.status" }];
    assert.deepEqual(apiCallValue({ pick }, { status: 200, data: answer }), {
      status: "shipped",
      text: "shipped",
      http_status: 200,
      error: "",
    });
    assert.deepEqual(apiCallValue({ pick }, { status: 404, error: "Not found" }), {
      status: null,
      text: "",
      http_status: 404,
      error: "Not found",
    });
    const long = apiCallValue({ pick: [{ name: "a", path: "$" }] }, { status: 200, data: "x".repeat(9_000) });
    assert.equal(String(long.a).length, 2_000);
  });

  it("names a ticked part, without clashes or taken names", () => {
    assert.equal(pickNameFor("order.status", new Set()), "status");
    assert.equal(pickNameFor("payment.status", new Set(["status"])), "payment_status");
    assert.equal(pickNameFor("items[].name", new Set(["name"])), "items_name");
    assert.equal(pickNameFor("order.order_number", new Set()), "order_number");
    assert.equal(pickNameFor("Your Name", new Set()), "your_name");
    assert.equal(pickNameFor("error", new Set()), "value_error");
    assert.equal(pickNameFor("$", new Set()), "value");
    assert.equal(pickNameFor("[0]", new Set()), "value_0");
  });
});

describe("the editor's checks", () => {
  const withStep = (c: Partial<CallApiConfig>, text = "Status: {{values.order.status}}") => {
    const def = emptyDefinition({ type: "message_received", mode: "any" });
    def.nodes = [
      {
        id: "api",
        type: "call_api",
        version: 1,
        config: { ...call({ saveAs: "order", pick: [{ name: "status", path: "status" }] }), ...c },
      },
      { id: "say", type: "send_message", version: 1, config: { text, media: null } },
    ];
    def.edges = [
      { id: "1", source: "trigger", sourceHandle: "next", target: "api" },
      { id: "2", source: "api", sourceHandle: "next", target: "say" },
      { id: "3", source: "api", sourceHandle: "failed", target: "say" },
    ];
    return def;
  };
  const codes = (def: ReturnType<typeof withStep>, ctx = {}) =>
    validateDefinition(def, ctx).map((i) => i.code);

  it("knows what the step saves", () => {
    assert.deepEqual(codes(withStep({})), []);
    assert.deepEqual(codes(withStep({}, "{{values.order.http_status}} {{values.order.error}}")), []);
    assert.deepEqual(codes(withStep({}, "{{values.order.total}}")), ["VALUE_PART"]);
    assert.deepEqual(codes(withStep({ url: "https://x.example.com/{{answers.nope}}" })), ["ANSWER_MISSING"]);
  });

  it("checks the key, the body and the names", () => {
    const apiKeys = new Map([["k1", { name: "Shop", origin: "https://shop.example.com" }]]);
    assert.deepEqual(codes(withStep({ keyId: "k1" }), { apiKeys }), []);
    assert.deepEqual(codes(withStep({ keyId: "gone" }), { apiKeys }), ["API_KEY_MISSING"]);
    assert.deepEqual(codes(withStep({ keyId: "k1", url: "https://evil.example.com/x" }), { apiKeys }), [
      "API_KEY_ELSEWHERE",
    ]);
    assert.deepEqual(codes(withStep({ method: "POST", bodyType: "json", body: "{" })), ["API_BODY"]);
    const twice = [
      { name: "status", path: "a" },
      { name: "status", path: "b" },
    ];
    assert.deepEqual(codes(withStep({ pick: twice })), ["API_PICK_TWICE"]);
    assert.deepEqual(codes(withStep({ url: "http://shop.example.com/x" })), ["API_NOT_PRIVATE"]);
  });
});

describe("the call", () => {
  type Seen = { method?: string; url?: string; headers: IncomingMessage["headers"]; body: string };
  const seen: Seen[] = [];
  let answers: Record<string, { status: number; headers?: Record<string, string>; body?: string }> = {};
  const make = () =>
    createServer((req, res) => {
      let body = "";
      req.on("data", (d) => {
        body += d;
      });
      req.on("end", () => {
        seen.push({ method: req.method, url: req.url, headers: req.headers, body });
        const a = answers[req.url ?? ""];
        if (!a) return; // never answers
        res.writeHead(a.status, a.headers);
        res.end(a.body);
      });
    });
  const shop = make();
  const other = make();
  let at = "";
  let elsewhere = "";
  before(async () => {
    for (const s of [shop, other]) await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    at = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;
    elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
  });
  after(() => {
    for (const s of [shop, other]) {
      s.closeAllConnections();
      s.close();
    }
  });
  beforeEach(() => {
    seen.length = 0;
    answers = {};
  });
  const key = { header: "X-Api-Key", value: "secret-123" };
  const send = (path: string, method = "GET", o: { timeoutMs?: number; body?: string } = {}) =>
    sendHttpCall({ method, url: `${at}${path}`, headers: { "x-shop": "dubai" }, body: o.body }, key, {
      allowPrivate: true,
      timeoutMs: o.timeoutMs,
    });
  const failure = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e) => e,
    );
    assert.ok(err instanceof HttpCallError, String(err));
    return err;
  };

  it("sends the key and reads JSON, text and nothing", async () => {
    answers = {
      "/json": { status: 200, body: '{"ok":true}' },
      "/text": { status: 200, body: "hello" },
      "/none": { status: 204 },
    };
    assert.deepEqual((await send("/json")).data, { ok: true });
    assert.equal(seen[0]?.headers["x-api-key"], "secret-123");
    assert.equal((await send("/text")).data, "hello");
    assert.equal((await send("/none")).data, null);
  });

  it("follows a redirect on the same website with the key, and to another one without it", async () => {
    answers = {
      "/a": { status: 302, headers: { location: "/b" } },
      "/b": { status: 200, body: '"same"' },
      "/away": { status: 302, headers: { location: `${elsewhere}/c` } },
      "/c": { status: 200, body: '"away"' },
    };
    assert.equal((await send("/a")).data, "same");
    assert.equal(seen[1]?.headers["x-api-key"], "secret-123");
    seen.length = 0;
    assert.equal((await send("/away")).data, "away");
    assert.equal(seen[1]?.url, "/c");
    assert.equal(seen[1]?.headers["x-api-key"], undefined);
    assert.equal(seen[1]?.headers["x-shop"], undefined);
  });

  it("never passes the data of a change on to another website, and gives up on a circle", async () => {
    answers = {
      "/post": { status: 307, headers: { location: `${elsewhere}/c` } },
      "/round": { status: 302, headers: { location: "/round" } },
    };
    assert.match((await failure(send("/post", "POST", { body: "{}" }))).message, /another website/);
    assert.equal(seen.length, 1);
    assert.match((await failure(send("/round"))).message, /keeps sending us/);
  });

  it("says what went wrong, without the key", async () => {
    answers = { "/no": { status: 401, body: "bad key secret-123" } };
    const refused = await failure(send("/no"));
    assert.deepEqual([refused.httpStatus, refused.failure], [401, "answer"]);
    assert.equal(refused.message, "Their system answered 401: bad key ••••");
    const slow = await failure(send("/never", "GET", { timeoutMs: 150 }));
    assert.deepEqual([slow.httpStatus, slow.failure], [null, "unclear"]);
    assert.match(slow.message, /too long/);
  });

  it("only calls the public internet", async () => {
    const err = await failure(sendHttpCall({ method: "GET", url: `${at}/x`, headers: {} }, null));
    assert.equal(err.failure, "refused");
    assert.match(err.message, /public internet/);
    assert.equal(seen.length, 0);
  });
});
