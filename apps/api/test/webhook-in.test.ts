import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * An automation's own link, on the local drill database: who can see and change it, and what is taken in
 * (checked, stored once, handed to the worker) or refused. The worker's part is in its own tests.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { automationWorkflows, emptyDefinition, webhookLimits } = await import("@relay/core/automations");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
await ctx.kairos.migrate();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const [org, branch, second] = [`org_wh${T}`, `br_wh${T}`, `br_wi${T}`];
const R = schema.webhookRequest;
const users: string[] = [];
const cookies: Record<string, string> = {};

async function person(role: "owner" | "agent") {
  const email = `${role}.${T}@hooks.test`;
  const password = "Hooks-test-1234";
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

const answer = async (res: Response) => {
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {}
  // biome-ignore lint/suspicious/noExplicitAny: answers of many shapes
  return { status: res.status, headers: res.headers, text, body: body as any };
};
const call = async (method: string, path: string, json?: unknown, o: { as?: string; in?: string } = {}) =>
  answer(
    await app.request(`/api/automations${path}${path.includes("?") ? "&" : "?"}branch=${o.in ?? branch}`, {
      method,
      headers: { cookie: cookies[o.as ?? "owner"] ?? "", "content-type": "application/json" },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    }),
  );
const send = async (url: string, body: unknown, headers: Record<string, string> = {}, method = "POST") =>
  answer(
    await app.request(new URL(url).pathname + new URL(url).search, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    }),
  );

type Kind = "live" | "paused" | "draft" | "archived";
async function automation(status: Kind = "live", trigger: object = {}) {
  const id = newId("automation");
  const versionId = newId("automationVersion");
  const def = emptyDefinition({
    type: "webhook",
    phonePath: "phone",
    country: "AE",
    pick: [{ name: "order", path: "order.id" }],
    ...trigger,
  } as never);
  await db.insert(schema.automation).values({
    id,
    organizationId: org,
    branchId: branch,
    name: "Hook",
    draft: def,
    status,
    liveVersionId: status === "draft" ? null : versionId,
    triggerType: def.trigger.type,
  });
  if (status !== "draft")
    await db.insert(schema.automationVersion).values({
      id: versionId,
      automationId: id,
      organizationId: org,
      number: 1,
      definition: def,
      checksum: "test",
    });
  const url = (await call("POST", `/${id}/webhook`)).body.webhook.url as string;
  return { id, url };
}
const stored = (id: string) => db.select().from(R).where(eq(R.automationId, id)).orderBy(R.id);
const handed = async (requestId: string) =>
  (
    await ctx.kairos.listRuns({
      tenantId: org,
      workflow: automationWorkflows.router.name,
      labels: { requestId },
      limit: 5,
    })
  ).length;

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Hooks", slug: org, createdAt: new Date() });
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
  await db.delete(schema.automation).where(eq(schema.automation.organizationId, org));
});
after(async () => {
  await sql`delete from kairos.wakeup where tenant_id = ${org}`;
  await sql`delete from kairos.run where tenant_id = ${org}`;
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  process.exit(0);
});

describe("the link", () => {
  it("is made once, kept encrypted, and only for people who edit automations", async () => {
    const { id, url } = await automation();
    const secret = url.split("/").at(-1) as string;
    assert.match(url, /\/webhooks\/in\/[\w-]{32}$/);
    assert.equal((await call("POST", `/${id}/webhook`)).body.webhook.url, url);
    const [row] = await db
      .select()
      .from(schema.automationWebhook)
      .where(eq(schema.automationWebhook.automationId, id));
    assert.ok(row && !JSON.stringify(row).includes(secret));
    for (const [method, path] of [
      ["POST", "webhook"],
      ["POST", "webhook/replace"],
      ["PATCH", "webhook"],
      ["GET", "webhook/latest"],
      ["GET", "webhook/requests"],
      ["GET", "webhook/requests/whr_x"],
    ] as const) {
      const json = method === "PATCH" ? { header: null } : undefined;
      const agent = await call(method, `/${id}/${path}`, json, { as: "agent" });
      assert.ok([403, 404].includes(agent.status), `${method} ${path} as agent: ${agent.status}`);
      assert.ok(!agent.text.includes(secret));
      assert.equal((await call(method, `/${id}/${path}`, json, { in: second })).status, 404);
    }
  });

  it("can be replaced: the old one stops at once", async () => {
    const { id, url } = await automation();
    const next = (await call("POST", `/${id}/webhook/replace`)).body.webhook.url as string;
    assert.notEqual(next, url);
    assert.equal((await send(url, { phone: "0501234567" })).status, 404);
    assert.equal((await send(next, { phone: "0501234567" })).status, 202);
  });

  it("answers a browser, and nothing for a made-up link", async () => {
    const { url } = await automation();
    assert.equal((await send(url, "", {}, "GET")).status, 200);
    assert.equal((await send(`http://x/webhooks/in/${"a".repeat(32)}`, {})).status, 404);
    assert.equal((await send("http://x/webhooks/in/short", {})).status, 404);
  });
});

describe("what comes in", () => {
  it("is stored and handed to the worker, in JSON or as a form", async () => {
    const { id, url } = await automation();
    const a = await send(url, { phone: "050 123 4567", order: { id: 1 } });
    assert.equal(a.status, 202);
    assert.deepEqual(a.body, { received: true, id: a.body.id });
    const form = await send(url, "phone=0501234567&order[id]=2", {
      "content-type": "application/x-www-form-urlencoded",
    });
    const data = new FormData();
    data.set("phone", "0501234567");
    data.set("order[id]", "3");
    data.set("cv", new Blob(["file"]), "cv.pdf");
    const multi = await answer(await app.request(new URL(url).pathname, { method: "POST", body: data }));
    const query = await send(`${url}?phone=0501234567&order.id=4`, "", { "content-type": "text/plain" });
    const rows = await stored(id);
    assert.deepEqual(
      new Set(rows.map((r) => String((r.data as { order: { id: unknown } }).order.id))),
      new Set(["1", "2", "3", "4"]),
    );
    for (const r of [a, form, multi, query]) assert.equal(await handed(r.body.id), 1);
    assert.ok(rows.every((r) => r.result === "received"));
  });

  it("starts once when the same event comes twice", async () => {
    const { id, url } = await automation();
    const body = { phone: "0501234567", order: { id: 7 } };
    const all = await Promise.all(Array.from({ length: 5 }, () => send(url, body)));
    assert.ok(all.every((r) => r.status === 202));
    assert.equal(all.filter((r) => r.body.repeat).length, 4);
    // The sender's own id counts more than the data, however long ago.
    const one = await send(url, { ...body, n: 1 }, { "x-shopify-webhook-id": "evt-1" });
    await db
      .update(R)
      .set({ receivedAt: new Date(Date.now() - 86_400_000) })
      .where(eq(R.id, one.body.id));
    assert.ok((await send(url, { ...body, n: 2 }, { "x-shopify-webhook-id": "evt-1" })).body.repeat);
    assert.ok(!(await send(url, { ...body, n: 2 }, { "x-shopify-webhook-id": "evt-2" })).body.repeat);
    // The same data a while later is a new event.
    await db
      .update(R)
      .set({ receivedAt: new Date(Date.now() - 120_000) })
      .where(eq(R.automationId, id));
    assert.ok(!(await send(url, body)).body.repeat);
  });

  it("is kept without starting anything while it isn't live", async () => {
    for (const [status, result, trigger] of [
      ["draft", "not_published", {}],
      ["paused", "paused", {}],
      ["live", "other_start", { type: "run_from_chat" }],
    ] as const) {
      const { id, url } = await automation(status, trigger);
      const r = await send(url, { phone: "0501234567" });
      assert.equal(r.status, 202);
      assert.equal((await stored(id))[0]?.result, result);
      assert.equal(await handed(r.body.id), 0);
      assert.deepEqual((await call("GET", `/${id}/webhook/latest`)).body.request.data, {
        phone: "0501234567",
      });
    }
    assert.equal((await send((await automation("archived")).url, { phone: "1" })).status, 410);
  });

  it("is refused without the secret header, once one is set", async () => {
    const { id, url } = await automation();
    assert.equal(
      (await call("PATCH", `/${id}/webhook`, { header: { name: "X-Key", value: "short" } })).status,
      422,
    );
    const header = { name: "X-Key", value: "a-long-secret" };
    const set = await call("PATCH", `/${id}/webhook`, { header });
    assert.equal(set.body.webhook.header, "X-Key");
    assert.ok(!set.text.includes(header.value));
    assert.equal((await send(url, { phone: "0501234567" })).status, 401);
    assert.equal((await send(url, { phone: "0501234567" }, { "x-key": "a-long-secreT" })).status, 401);
    assert.equal((await send(url, { phone: "0501234567" }, { "x-key": header.value })).status, 202);
    assert.deepEqual((await stored(id)).map((r) => r.result).sort(), [
      "received",
      "wrong_header",
      "wrong_header",
    ]);
    await call("PATCH", `/${id}/webhook`, { header: null });
    assert.equal((await send(url, { phone: "0501234567", again: 1 })).status, 202);
  });

  it("is refused when it's too big, unreadable or too much", async () => {
    const { id, url } = await automation();
    assert.equal((await send(url, { x: "y".repeat(webhookLimits.bytes) })).status, 413);
    assert.equal((await send(url, "{oops")).status, 400);
    assert.equal((await send(url, "")).status, 400);
    const row = await stored(id);
    assert.deepEqual(
      row.map((r) => [r.result, r.data]),
      [
        ["too_big", null],
        ["unreadable", null],
        ["unreadable", null],
      ],
    );
    const key = `limit:webhook-in:${id}:${Math.floor(Date.now() / 60_000)}`;
    await ctx.redis.set(key, webhookLimits.perMinute, "EX", 60);
    const full = await send(url, { phone: "0501234567" });
    // The minute may just have turned; then the count starts again.
    if (Math.floor(Date.now() / 60_000) === Number(key.split(":").at(-1))) {
      assert.equal(full.status, 429);
      assert.equal(full.headers.get("retry-after"), "60");
    }
  });
});

describe("the log", () => {
  it("shows pages, newest first, and forgets the data of older ones", async () => {
    const { id, url } = await automation("paused");
    const n = webhookLimits.keepData + 10;
    const at = Date.now() - 1_000_000;
    await db.insert(R).values(
      Array.from({ length: n }, (_, i) => ({
        id: `whr_${(at + i).toString(36).padStart(12, "0")}`,
        organizationId: org,
        automationId: id,
        data: { i },
        // The oldest one hasn't been looked at by the worker yet.
        result: i === 0 ? ("received" as const) : ("started" as const),
      })),
    );
    await send(url, { last: true });
    const rows = await stored(id);
    assert.equal(rows.filter((r) => r.data !== null).length, webhookLimits.keepData + 1);
    assert.deepEqual(rows[0]?.data, { i: 0 });
    const first = (await call("GET", `/${id}/webhook/requests`)).body;
    assert.equal(first.requests.length, 50);
    assert.ok(first.more && !JSON.stringify(first).includes('"data"'));
    const next = (await call("GET", `/${id}/webhook/requests?before=${first.requests.at(-1).id}`)).body;
    assert.ok(next.requests[0].id < first.requests.at(-1).id);
    const one = await call("GET", `/${id}/webhook/requests/${first.requests[0].id}`);
    assert.deepEqual(one.body.request.data, { last: true });
  });
});
