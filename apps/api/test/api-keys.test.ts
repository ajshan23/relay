import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * Saved keys and the Test button of "Call an API" steps, on the local drill database with a fake shop:
 * a key can't be read back or sent elsewhere, and only people who edit automations get near it.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.AGENT_TOOLS_ALLOW_PRIVATE = "1";
process.env.CHANNEL_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const seen: { url?: string; headers: IncomingHttpHeaders; body: string }[] = [];
const shop = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => {
    body += d;
  });
  req.on("end", () => {
    seen.push({ url: req.url, headers: req.headers, body });
    res.writeHead(req.url?.startsWith("/bad") ? 422 : 200, { "content-type": "application/json" });
    res.end('{"order":{"status":"shipped"},"items":[{"name":"Shirt"}]}');
  });
});
await new Promise<void>((r) => shop.listen(0, "127.0.0.1", r));
const at = `http://127.0.0.1:${(shop.address() as AddressInfo).port}`;

const { newId } = await import("@relay/core");
const { emptyDefinition, nodeSpecs } = await import("@relay/core/automations");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const [org, branch, second] = [`org_ak${T}`, `br_ak${T}`, `br_al${T}`];
const users: string[] = [];
const cookies: Record<"owner" | "agent", string> = { owner: "", agent: "" };

async function person(role: "owner" | "agent") {
  const email = `${role}.${T}@keys.test`;
  const password = "Keys-test-1234";
  const r = await auth.api.signUpEmail({ body: { email, password, name: role } });
  users.push(r.user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, r.user.id));
  await db.insert(schema.member).values({
    id: newId("member"),
    organizationId: org,
    userId: r.user.id,
    role: role === "owner" ? "owner" : "member",
    createdAt: new Date(),
  });
  const res = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
  cookies[role] = cookie;
}
const call = async (
  method: string,
  path: string,
  json?: unknown,
  o: { as?: "owner" | "agent"; in?: string } = {},
) => {
  const res = await app.request(`/api/automations${path}?branch=${o.in ?? branch}`, {
    method,
    headers: { cookie: cookies[o.as ?? "owner"], "content-type": "application/json" },
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
  });
  const text = await res.text();
  // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes
  return { status: res.status, text, body: (text ? JSON.parse(text) : null) as any };
};
const key = {
  name: "Shop",
  url: `${at}/orders/{{answers.order}}`,
  header: "Authorization",
  value: "Bearer abcd-9876",
};
const step = (over: object = {}) => ({
  ...nodeSpecs.call_api.defaults(),
  url: `${at}/orders/{{answers.order}}`,
  ...over,
});

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Keys", slug: org, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "starter" });
  await db.insert(schema.branch).values([
    { id: branch, organizationId: org, name: "One", slug: "one" },
    { id: second, organizationId: org, name: "Two", slug: "two" },
  ]);
  await ensureBuiltInRoles(db, org);
  await person("owner");
  await person("agent");
});
beforeEach(async () => {
  seen.length = 0;
  await db.delete(schema.savedApiKey).where(eq(schema.savedApiKey.organizationId, org));
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  shop.closeAllConnections();
  shop.close();
  process.exit(0);
});

describe("saved keys", () => {
  it("keeps a key for one website, encrypted, and never gives it back", async () => {
    const made = await call("POST", "/keys", key);
    assert.equal(made.status, 201);
    assert.deepEqual(
      { ...made.body.key, id: undefined },
      { id: undefined, name: "Shop", origin: at, header: "Authorization", hint: "9876" },
    );
    const list = await call("GET", "/keys");
    assert.equal(list.body.keys.length, 1);
    assert.ok(!list.text.includes("abcd") && !made.text.includes("abcd"));
    const [row] = await db
      .select()
      .from(schema.savedApiKey)
      .where(eq(schema.savedApiKey.id, made.body.key.id));
    assert.ok(row && !row.secret.includes("abcd"));
    // Another branch doesn't see it.
    assert.equal((await call("GET", "/keys", undefined, { in: second })).body.keys.length, 0);
  });

  it("is only for people who edit automations", async () => {
    const { id } = (await call("POST", "/keys", key)).body.key;
    for (const [method, path, json] of [
      ["GET", "/keys", undefined],
      ["POST", "/keys", key],
      ["PATCH", `/keys/${id}`, { value: "x" }],
      ["DELETE", `/keys/${id}`, undefined],
      ["POST", "/test-call", { config: step(), values: {} }],
    ] as const)
      assert.equal((await call(method, path, json, { as: "agent" })).status, 403, `${method} ${path}`);
    assert.equal((await call("PATCH", `/keys/${id}`, { value: "x" }, { in: second })).status, 404);
    assert.equal(seen.length, 0);
  });

  it("needs a real address, and refuses what can't be a header", async () => {
    assert.equal((await call("POST", "/keys", { ...key, url: "https://{{answers.site}}/x" })).status, 422);
    assert.equal((await call("POST", "/keys", { ...key, header: "Bad header:" })).status, 422);
    assert.equal((await call("POST", "/keys", { ...key, value: "line\nbreak" })).status, 422);
  });

  it("can't be deleted while an automation uses it", async () => {
    const { id } = (await call("POST", "/keys", key)).body.key;
    const draft = emptyDefinition();
    draft.nodes = [{ id: "api", type: "call_api", version: 1, config: step({ keyId: id }) }];
    const automation = newId("automation");
    await db
      .insert(schema.automation)
      .values({ id: automation, organizationId: org, branchId: branch, name: "Orders", draft });
    const no = await call("DELETE", `/keys/${id}`);
    assert.equal(no.status, 409);
    assert.match(no.body.message, /“Orders” uses this key/);
    await db.delete(schema.automation).where(eq(schema.automation.id, automation));
    assert.equal((await call("DELETE", `/keys/${id}`)).status, 204);
  });
});

describe("the Test button", () => {
  it("really calls with the typed values and the key, on the smallest plan too", async () => {
    const { id } = (await call("POST", "/keys", key)).body.key;
    const r = await call("POST", "/test-call", {
      config: step({ keyId: id, pick: [{ name: "status", path: "order.status" }] }),
      values: { "answers.order": "10 01" },
    });
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.ok, r.body.status], [true, 200]);
    assert.deepEqual(r.body.paths, ["order.status", "items[].name"]);
    assert.equal(r.body.saved.status, "shipped");
    assert.equal(seen[0]?.url, "/orders/10%2001");
    assert.equal(seen[0]?.headers.authorization, "Bearer abcd-9876");
    assert.ok(!r.text.includes("abcd"));
  });

  it("shows what went wrong and what was sent", async () => {
    const r = await call("POST", "/test-call", {
      config: step({ method: "POST", url: `${at}/bad`, bodyType: "json", body: '{"a":"{{answers.x}}"}' }),
      values: { "answers.x": 'say "hi"' },
    });
    assert.deepEqual([r.body.ok, r.body.status], [false, 422]);
    assert.equal(r.body.request.body, '{"a":"say \\"hi\\""}');
    assert.equal((await call("POST", "/test-call", { config: step({ url: "" }) })).status, 422);
  });

  it("won't take a key to another website", async () => {
    const { id } = (await call("POST", "/keys", key)).body.key;
    const r = await call("POST", "/test-call", {
      config: step({ keyId: id, url: `${at.replace("127.0.0.1", "localhost")}/x` }),
    });
    assert.equal(r.status, 422);
    assert.equal(seen.length, 0);
  });

  it("stops after 30 a minute", async () => {
    const all = await Promise.all(
      Array.from({ length: 40 }, () => call("POST", "/test-call", { config: step(), values: {} })),
    );
    assert.ok(all.some((r) => r.status === 429));
  });
});
