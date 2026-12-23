import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Report, setErrorSink } from "@relay/errors";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { internalError } from "../src/lib/internal-error";

/* What the API answers, and reports, when a request fails in a way nobody planned for. */

const reports: Report[] = [];
setErrorSink((r) => reports.push(r));

const inner = new Hono<{ Variables: { access: { orgId: string; userId: string } } }>();
inner.use(async (c, next) => {
  c.set("access", { orgId: "org_1", userId: "usr_1" });
  await next();
});
inner.get("/:id/messages", () => {
  throw new TypeError("boom");
});
inner.get("/refused", () => {
  throw new HTTPException(413, { message: "too big" });
});
inner.post("/", bodyLimit({ maxSize: 5 }), (c) => c.text("ok"));
const app = new Hono();
app.route("/api/conversations", inner);
app.onError((err, c) => internalError(err, c, "api"));

describe("a request that fails", () => {
  it("answers with the reference that's on the report, and says whose and which route", async () => {
    const res = await app.request("/api/conversations/conv_123/messages?q=Asha");
    assert.equal(res.status, 500);
    const body = (await res.json()) as { error: string; reference: string };
    assert.equal(body.error, "internal_error");
    const [r] = reports;
    assert.equal(body.reference, r?.reference);
    assert.equal(r?.orgId, "org_1");
    assert.equal(r?.userId, "usr_1");
    assert.deepEqual(r?.ids, { route: "GET /api/conversations/:id/messages" });
    assert.ok(!JSON.stringify(body).includes("boom"), "the inside of the error stays inside");
  });

  it("isn't an error when the API refused on purpose", async () => {
    reports.length = 0;
    assert.equal((await app.request("/api/conversations/refused")).status, 413);
    assert.equal(
      (await app.request("/api/conversations", { method: "POST", body: "much too long" })).status,
      413,
    );
    assert.equal(reports.length, 0);
  });
});
