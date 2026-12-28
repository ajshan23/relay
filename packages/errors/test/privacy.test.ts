import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanEvent } from "../src/event";
import { cleanPath, cleanText } from "../src/privacy";

describe("what may leave in an error's text", () => {
  const cases: [string, string, string][] = [
    [
      "a failed statement keeps the statement and loses the values",
      'Failed query: insert into "message" ("id", "content") values ($1, $2)\nparams: msg_1,{"type":"text","text":"My card is 4111 1111 1111 1111"},Asha',
      'Failed query: insert into "message" ("id", "content") values ($1, $2) [values removed]',
    ],
    [
      "a duplicate key",
      'duplicate key value violates unique constraint "message_account_external_uidx" Key (phone)=(919847012345) already exists.',
      'duplicate key value violates unique constraint "message_account_external_uidx" Key (phone)=(…) already exists.',
    ],
    [
      "text a parser quotes",
      `Unexpected token 'H', "Hello, I am Asha" is not valid JSON`,
      `Unexpected token 'H', "…" is not valid JSON`,
    ],
    [
      "a link other systems answer on",
      "POST https://relay.example/webhooks/answer/run_01abc.payment.xKMgValGZQ3lLctGsEFpKriK7ai failed",
      "POST https://relay.example/webhooks/answer/… failed",
    ],
    ["a name in quotes", 'No template for "Asha Rao"', 'No template for "…"'],
    [
      "our own names in quotes",
      'column "providerMeta" of "channel_account"',
      'column "providerMeta" of "channel_account"',
    ],
    ["a phone number", "Could not send to +91 98470 12345 now", "Could not send to [number] now"],
    ["an email address", "No inbox for asha.rao+x@example.co.in", "No inbox for [email]"],
    [
      "a token in an address",
      "GET https://graph.facebook.com/v27.0/123/media?access_token=EAAGabcdef1234567890 failed",
      "GET https://graph.facebook.com/v27.0/123/media?… failed",
    ],
    [
      "a password in an address",
      "connect postgres://relay:s3cret@db.host:5432/relay",
      "connect postgres://…@db.host:5432/relay",
    ],
    ["a bearer token", "sent Authorization: Bearer abc.def-ghi", "sent Authorization: Bearer …"],
    [
      "an API key",
      "Incorrect API key provided: sk-proj-abcdEFGH1234567890",
      "Incorrect API key provided: [key]",
    ],
    [
      "our own ids stay whole",
      "chat conv_01mahaj5tk6b0mp6wbm8jvfa28 of org_01m78d5zqst5gcty7qbfwh6cyx",
      "chat conv_01mahaj5tk6b0mp6wbm8jvfa28 of org_01m78d5zqst5gcty7qbfwh6cyx",
    ],
    [
      "ordinary errors",
      "Cannot read properties of undefined (reading 'branchId')",
      "Cannot read properties of undefined (reading 'branchId')",
    ],
    [
      "codes and small numbers",
      "Graph API 500 (code 131000) after 15000 ms",
      "Graph API 500 (code 131000) after 15000 ms",
    ],
    ["addresses of machines", "connect ECONNREFUSED 127.0.0.1:6379", "connect ECONNREFUSED 127.0.0.1:6379"],
  ];
  for (const [name, from, to] of cases) it(name, () => assert.equal(cleanText(from), to));

  it("is never very long", () => {
    assert.ok(cleanText("word ".repeat(5000)).length < 520);
  });

  it("stays quick on strange input", () => {
    const started = performance.now();
    for (const odd of [
      '"'.repeat(20_000),
      "1 ".repeat(20_000),
      "a@".repeat(20_000),
      "=(".repeat(20_000),
      "http://".repeat(5_000),
    ])
      cleanText(odd);
    assert.ok(performance.now() - started < 500, `${performance.now() - started} ms`);
  });

  it("keeps an address's path only", () => {
    assert.equal(
      cleanPath("https://app.relay.test/conversations?q=Asha&c=conv_01mahaj5tk6b0mp6wbm8jvfa28#x"),
      "https://app.relay.test/conversations",
    );
    assert.equal(cleanPath("/api/contacts?q=98470"), "/api/contacts");
  });
});

describe("the last gate", () => {
  it("lets only the listed parts through", () => {
    const sent = cleanEvent({
      message: "for asha@example.com",
      exception: {
        values: [
          {
            type: "Error",
            value: "to 919847012345",
            stacktrace: { frames: [{ filename: "https://x.test/a.js?token=abc", vars: { text: "Hello" } }] },
          },
        ],
      },
      request: {
        url: "https://x.test/reset?token=abc",
        method: "POST",
        headers: { cookie: "a" },
        data: "Hello",
      } as never,
      user: { id: "usr_1", email: "asha@example.com", ip_address: "1.2.3.4" } as never,
      extra: { body: "Hello" },
      contexts: { os: { name: "linux" }, state: { redux: "Hello" }, ids: { messageId: "msg_1" } },
      breadcrumbs: [
        { category: "fetch", data: { url: "/api/contacts?q=Asha", method: "GET", body: "Hello" } },
      ],
    });
    const text = JSON.stringify(sent);
    for (const secret of ["asha", "Asha", "Hello", "98470", "abc", "1.2.3.4", "cookie"])
      assert.ok(!text.includes(secret), `${secret} in ${text}`);
    assert.deepEqual(sent.user, { id: "usr_1" });
    assert.deepEqual(sent.contexts, { os: { name: "linux" }, ids: { messageId: "msg_1" } });
    assert.equal(sent.breadcrumbs?.[0]?.data?.url, "/api/contacts");
  });
});
