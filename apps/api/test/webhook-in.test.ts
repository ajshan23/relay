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
const { automationEvents, automationWorkflows, emptyDefinition, webhookLimits } = await import(
  "@relay/core/automations"
);
const { answerLink, answerScope, matchScope } = await import("@relay/core/webhook-answer");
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
  await sql`delete from kairos.event where tenant_id = ${org}`;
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
    assert.equal((await send(`http://x/webhooks/in/${"a".repeat(32)}`, "", {}, "GET")).status, 404);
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

describe("answers for a step that waits", () => {
  const step = (config: object, id = "wait") => ({
    id,
    type: "wait_webhook",
    version: 1,
    config: { timeoutMinutes: 60, saveAs: "payment", pick: [{ name: "status", path: "status" }], ...config },
  });
  const byOrder = { by: "match", matchPath: "order.id", matchValue: "{{values.order.id}}" };
  /** An automation with these steps, and its versions' ids. */
  async function waiting(nodes: object[], older: object[] = []) {
    const made = await automation("live", { type: "run_from_chat" });
    const [version] = await db
      .select()
      .from(schema.automationVersion)
      .where(eq(schema.automationVersion.automationId, made.id));
    assert.ok(version);
    await db
      .update(schema.automationVersion)
      .set({ definition: { ...version.definition, nodes: nodes as never } })
      .where(eq(schema.automationVersion.id, version.id));
    const before = newId("automationVersion");
    await db.insert(schema.automationVersion).values({
      ...version,
      id: before,
      number: 2,
      definition: { ...version.definition, nodes: older as never },
    });
    return { ...made, versionId: version.id, older: before };
  }
  const flow = ctx.kairos.workflow(automationWorkflows.run, async () => null);
  /** A run of it; with a scope, one that is waiting there right now. */
  async function run(a: { id: string; versionId: string }, scope?: (runId: string) => string | null) {
    const { runId } = await ctx.kairos.start(
      flow,
      { automationId: a.id, versionId: a.versionId, contactId: "ct_x" },
      { tenantId: org },
    );
    if (scope)
      await sql`insert into kairos.wait (id, run_id, seq, tenant_id, event_key, scope, status)
        values (${`w_${runId}`}, ${runId}, 1, ${org}, ${automationEvents.webhookAnswered}, ${scope(runId)}, 'open')`;
    return runId;
  }
  const own = (runId: string, name = "payment") =>
    answerLink("http://x", process.env.CHANNEL_SECRET_KEY ?? "", runId, name);
  const announced = (scope: string | null) =>
    sql`select payload, matched_runs from kairos.event where tenant_id = ${org} and scope = ${scope} order by created_at`;

  it("on a customer's own link wakes that customer's run, and nobody else's", async () => {
    const a = await waiting([step({})]);
    const scope = (id: string) => answerScope(id, "payment");
    const [asha, ravi] = [await run(a, scope), await run(a, scope)];
    assert.equal((await send(own(asha), "", {}, "GET")).status, 200);
    // The same words for two customers are two answers.
    const first = await send(own(asha), { status: "paid", card: "4242" });
    const second = await send(own(ravi), { status: "paid", card: "4242" });
    assert.deepEqual([first.status, second.status, second.body.repeat], [202, 202, undefined]);
    assert.ok((await send(own(asha), { status: "paid", card: "4242" })).body.repeat);
    const events = await announced(scope(asha));
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]?.matched_runs, [asha]);
    // Only what the step keeps is passed on.
    assert.deepEqual(events[0]?.payload.parts, { status: "paid" });
    assert.deepEqual(
      (await stored(a.id)).map((r) => [r.result, r.waitName, r.runId]),
      [
        ["answered", "payment", asha],
        ["answered", "payment", ravi],
        ["repeat", "payment", null],
      ],
    );
  });

  it("is kept when the run isn't there yet, taken without data, and noted when it's too late", async () => {
    const a = await waiting([step({})]);
    const runId = await run(a);
    assert.equal((await send(own(runId), "")).status, 202);
    assert.equal((await send(own(runId), "{oops")).status, 400);
    assert.equal((await announced(answerScope(runId, "payment"))).length, 1);
    await sql`update kairos.run set status = 'completed', finished_at = now() where id = ${runId}`;
    assert.equal((await send(own(runId), { status: "late" })).status, 202);
    assert.deepEqual(
      (await stored(a.id)).map((r) => [r.result, r.contactId]),
      [
        ["early", null],
        ["unreadable", null],
        ["ended", "ct_x"],
      ],
    );
    assert.equal((await announced(answerScope(runId, "payment"))).length, 1);
  });

  it("is refused on a made-up or changed link", async () => {
    const a = await waiting([step({})]);
    const runId = await run(a);
    const mac = own(runId).split(".").at(-1);
    for (const bad of [`${runId}.refund.${mac}`, `${runId}x.payment.${mac}`, "x", `${runId}.payment.`]) {
      assert.equal((await send(`http://x/webhooks/answer/${bad}`, {})).status, 404, bad);
      assert.equal((await send(`http://x/webhooks/answer/${bad}`, "", {}, "GET")).status, 404, bad);
    }
    assert.equal((await send(own("run_gone"), {})).status, 404);
    assert.equal((await stored(a.id)).length, 0);
  });

  it("finds the customer by a value, also for a run on an older version", async () => {
    const a = await waiting([step(byOrder)], [step({ ...byOrder, matchPath: "ref" })]);
    const scope = (v: unknown) => () => matchScope(a.id, "payment", v);
    const now = await run(a, scope("1001"));
    const old = await run({ id: a.id, versionId: a.older }, scope("R-7"));
    await run(a, scope("1002"));
    const to = `${a.url}/payment`;
    assert.equal((await send(to, "", {}, "GET")).status, 200);
    const one = await send(to, { order: { id: 1001 }, status: "paid" });
    const two = await send(to, { ref: "R-7", status: "paid" });
    const none = await send(to, { order: { id: 9 }, status: "paid" });
    const lost = await send(to, { status: "paid" });
    const rows = await stored(a.id);
    const of = (id: string) => rows.find((r) => r.id === id);
    assert.deepEqual(
      [one, two, none, lost].map((r) => [of(r.body.id)?.result, of(r.body.id)?.runId]),
      [
        ["answered", now],
        ["answered", old],
        ["early", null],
        ["no_match", null],
      ],
    );
  });

  it("goes by the same rules as the automation's own link", async () => {
    const a = await waiting([step(byOrder)]);
    const to = `${a.url}/payment`;
    await call("PATCH", `/${a.id}/webhook`, { header: { name: "X-Key", value: "a-long-secret" } });
    assert.equal((await send(to, { order: { id: 1 } })).status, 401);
    assert.equal((await send(to, { order: { id: 1 } }, { "x-key": "a-long-secret" })).status, 202);
    assert.equal((await send(`${a.url}/Not-A-Name`, {})).status, 404);
    assert.equal((await send(`http://x/webhooks/in/${"a".repeat(32)}/payment`, {})).status, 404);
  });

  it("shows a test in the step, apart from what starts the automation", async () => {
    const { id, url } = await waiting([step({})]);
    await send(`${url}/payment`, { status: "paid" });
    await send(`${url}/refund`, { status: "back" });
    await send(url, { phone: "0501234567" });
    assert.deepEqual(
      (await stored(id)).map((r) => [r.result, r.waitName]),
      [
        ["test", "payment"],
        ["not_published", "refund"],
        ["other_start", null],
      ],
    );
    const latest = async (q = "") => (await call("GET", `/${id}/webhook/latest${q}`)).body.request?.data;
    assert.deepEqual(await latest("?wait=payment"), { status: "paid" });
    assert.deepEqual(await latest("?wait=refund"), { status: "back" });
    assert.equal(await latest("?wait=other"), undefined);
    assert.deepEqual(await latest(), { phone: "0501234567" });
    const { requests } = (await call("GET", `/${id}/webhook/requests`)).body;
    assert.equal(requests.at(-1).waitName, "payment");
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
