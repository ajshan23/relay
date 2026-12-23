import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTunnel } from "../src/tunnel";

const dsn = "https://public@o1.ingest.example.test/42";
const report = (to = dsn, extra = "") =>
  `${JSON.stringify({ dsn: to })}\n{"type":"event"}\n{"message":"x${extra}"}`;
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request("https://app.relay.test/problem-reports", { method: "POST", body, headers });

function setup(to: string | undefined = dsn) {
  const sent: { url: string; init: RequestInit }[] = [];
  const pass = createTunnel({
    dsn: to,
    send: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response("{}", { status: 200 });
    }) as never,
  });
  return { pass, sent };
}

describe("passing the browser's reports on", () => {
  it("sends a report for our project to its place, without cookies or the sender's address", async () => {
    const { pass, sent } = setup();
    const res = await pass(post(report(), { cookie: "session=secret", "x-forwarded-for": "1.2.3.4" }));
    assert.equal(res.status, 200);
    assert.equal(sent[0]?.url, "https://o1.ingest.example.test/api/42/envelope/");
    assert.deepEqual(sent[0]?.init.headers, { "content-type": "application/x-sentry-envelope" });
    assert.equal(new TextDecoder().decode(sent[0]?.init.body as Uint8Array), report());
  });

  it("isn't a way to reach anything else", async () => {
    const { pass, sent } = setup();
    for (const [body, status] of [
      [report("https://public@evil.example.test/42"), 403],
      [report("https://public@o1.ingest.example.test/43"), 403],
      ["not a report", 400],
      ["{}\n", 400],
      [report(dsn, "x".repeat(210_000)), 413],
    ] as const)
      assert.equal((await pass(post(body))).status, status);
    assert.equal(sent.length, 0);
  });

  it("stops a flood", async () => {
    const { pass, sent } = setup();
    const answers = await Promise.all(Array.from({ length: 400 }, () => pass(post(report()))));
    assert.ok(answers.filter((r) => r.status === 429).length >= 100);
    assert.ok(sent.length <= 300);
  });

  it("isn't there when error tracking is off", async () => {
    const { pass } = setup("");
    assert.equal((await pass(post(report()))).status, 404);
  });
});
