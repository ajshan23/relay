import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * Trying the agent from a shared link, on the local drill database with a stand-in AI server: who may
 * make a link, that it ends when it should, that a stranger learns nothing about the business beyond
 * the answer, and the limits.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

type AiCall = { url: string; body: { input?: unknown; tools?: { name: string }[]; instructions?: string } };
const aiCalls: AiCall[] = [];
let output: unknown[] = [];
const say = (text: string) => {
  output = [
    {
      type: "message",
      id: "m1",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text, annotations: [] }],
    },
  ];
};
const ai = createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => {
    raw += d;
  });
  req.on("end", () => {
    aiCalls.push({ url: req.url ?? "", body: JSON.parse(raw || "{}") });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "r1",
        object: "response",
        created_at: 1,
        status: "completed",
        model: "gpt-5.4-mini",
        output,
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          total_tokens: 15,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 0 },
        },
      }),
    );
  });
});
await new Promise<void>((r) => ai.listen(0, "127.0.0.1", r));
process.env.OPENAI_BASE_URL = `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`;
process.env.OPENAI_API_KEY = "test-key";
process.env.AI_MODEL_FAST = "gpt-5.4-mini";

const { encryptSecret, newId } = await import("@relay/core");
const { readTryLinkSecret, tryLimits, tryLinkSecret } = await import("@relay/core/try-link");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { visitorOf } = await import("../src/lib/limit");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_tl${T}`;
const branch = `br_tl${T}`;
const agentId = `agt_tl${T}`;
const users: string[] = [];
let owner = "";
let viewer = "";
let visitor = 0;

async function signIn(role: "owner" | "member") {
  const email = `${role}.${T}@trylink.test`;
  const password = "Try-link-test-1234";
  const { user } = await auth.api.signUpEmail({ body: { email, password, name: role } });
  users.push(user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId: user.id, role, createdAt: new Date() });
  const res = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
  return { cookie, id: user.id };
}

const manage = async (method: string, json?: unknown, cookie = owner) => {
  const res = await app.request(`/api/agents/${agentId}/link?branch=${branch}`, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: json === undefined ? undefined : JSON.stringify(json),
  });
  return {
    status: res.status,
    body: (await res.json()) as { link: { secret: string; turns: number } | null },
  };
};
const stranger = async (path: "open" | "turn", json: unknown, ip = `203.0.113.${visitor}`) => {
  const res = await app.request(`/api/try-link/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": ip },
    body: JSON.stringify(json),
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
};
const ask = (secret: string, text = "How much is cleaning?", ip?: string) =>
  stranger("turn", { secret, messages: [{ from: "customer", text }] }, ip);
const newLink = async () => {
  const { body } = await manage("POST", { renew: true });
  assert.ok(body.link);
  return body.link.secret;
};

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Lumen Dental", slug: org, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "growth" });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  const roles = await ensureBuiltInRoles(db, org).then(() =>
    db.select().from(schema.role).where(eq(schema.role.organizationId, org)),
  );
  owner = (await signIn("owner")).cookie;
  const v = await signIn("member");
  viewer = v.cookie;
  await db.insert(schema.memberGrant).values({
    id: newId("memberGrant"),
    organizationId: org,
    userId: v.id,
    roleId: roles.find((r) => r.builtIn === "viewer")?.id ?? "",
    allBranches: true,
    allNumbers: true,
  });
  await db.insert(schema.aiAgent).values({
    id: agentId,
    organizationId: org,
    branchId: branch,
    role: "Front desk",
    instructions: "Secret internal rule: discounts up to 40% for complaints.",
    handoff: { when: "", assignToUserId: null, message: "A person will be with you soon." },
  });
  // A tool of the business's own: strangers must never reach it.
  await db.insert(schema.aiTool).values({
    id: newId("aiTool"),
    organizationId: org,
    branchId: branch,
    agentId,
    kind: "http",
    name: "find_order",
    title: "Find order",
    config: {
      method: "GET",
      url: "https://erp.lumen.example/orders",
      inputs: [],
      headers: [],
      query: [],
    } as never,
    secret: encryptSecret({ header: "authorization", value: "x" }, ctx.config.CHANNEL_SECRET_KEY ?? ""),
  });
});
beforeEach(async () => {
  visitor++;
  aiCalls.length = 0;
  say("Cleaning is AED 250.");
  const keys = await ctx.redis.keys("limit:try-*");
  if (keys.length) await ctx.redis.del(...keys);
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  ai.close();
  setTimeout(() => process.exit(), 200).unref();
});

describe("the secret", () => {
  it("only fits the link and the key it was made with", () => {
    const id = newId("tryLink");
    const s = tryLinkSecret("k".repeat(32), id);
    assert.equal(readTryLinkSecret("k".repeat(32), s), id);
    assert.equal(readTryLinkSecret("x".repeat(32), s), null);
    const other = tryLinkSecret("k".repeat(32), newId("tryLink"));
    for (const bad of ["", id, `${s}x`, s.slice(0, -1), `${s.split(".")[0]}.${other.split(".")[1]}`])
      assert.equal(readTryLinkSecret("k".repeat(32), bad), null, bad);
  });
});

describe("making a link", () => {
  it("is for people who may change the agent", async () => {
    for (const m of ["GET", "POST", "DELETE"])
      assert.equal((await manage(m, m === "POST" ? {} : undefined, viewer)).status, 403);
    assert.equal((await manage("GET", undefined, "none=1")).status, 401);
  });

  it("gives the same one until a new one is asked for", async () => {
    const first = await newLink();
    assert.equal((await manage("POST", {})).body.link?.secret, first);
    const second = await newLink();
    assert.notEqual(second, first);
    assert.equal((await stranger("open", { secret: first })).status, 404);
    assert.equal((await stranger("open", { secret: second })).status, 200);
  });
});

describe("a stranger with the link", () => {
  it("sees who they're talking to and gets an answer, and nothing about how", async () => {
    const secret = await newLink();
    const { body: about, headers } = await stranger("open", { secret });
    assert.deepEqual(Object.keys(about).sort(), ["agentName", "businessName", "handoffMessage", "questions"]);
    assert.equal(headers.get("cache-control"), "no-store");
    const r = await ask(secret);
    assert.deepEqual(r.body, { outcome: { kind: "reply", text: "Cleaning is AED 250." }, cards: [] });
    assert.doesNotMatch(JSON.stringify([about, r.body]), /discount|internal|usage|knowledge|org_|agt_/i);
    assert.equal((await manage("GET")).body.link?.turns, 1);
  });

  it("never gets the business's own tools, which the team's Try has", async () => {
    await ask(await newLink());
    const names = (aiCalls[0]?.body.tools ?? []).map((t) => t.name);
    assert.ok(names.length > 0);
    assert.ok(!names.includes("find_order"), names.join());
    aiCalls.length = 0;
    await app.request(`/api/agents/${agentId}/try?branch=${branch}`, {
      method: "POST",
      headers: { cookie: owner, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ from: "customer", text: "Where is my order?" }] }),
    });
    assert.ok((aiCalls[0]?.body.tools ?? []).some((t) => t.name === "find_order"));
  });

  it("isn't told why a chat is handed over", async () => {
    output = [
      {
        type: "function_call",
        id: "f1",
        call_id: "c1",
        name: "hand_to_person",
        arguments: JSON.stringify({ reason: "angry customer", summary: "Wants a refund, seems difficult" }),
        status: "completed",
      },
    ];
    const r = await ask(await newLink(), "I want a person");
    assert.doesNotMatch(JSON.stringify(r.body), /angry|difficult/);
  });

  it("gets the same words when it ended, was switched off or never was", async () => {
    const secret = await newLink();
    await manage("DELETE");
    const off = await stranger("open", { secret });
    const ended = await newLink();
    await db
      .update(schema.tryLink)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.tryLink.agentId, agentId));
    const over = await ask(ended);
    const never = await stranger("open", { secret: "nothing" });
    for (const r of [off, over, never]) assert.deepEqual([r.status, r.body], [404, off.body]);
    assert.equal(aiCalls.length, 0);
    // An ended link is replaced the next time the dialog opens.
    assert.notEqual((await manage("POST", {})).body.link?.secret, ended);
  });

  it("stops with the business's plan", async () => {
    const secret = await newLink();
    const plan = eq(schema.organizationPlan.organizationId, org);
    await db
      .update(schema.organizationPlan)
      .set({ plan: "trial", trialEndsAt: new Date(0) })
      .where(plan);
    assert.equal((await ask(secret)).status, 404);
    await db.update(schema.organizationPlan).set({ plan: "growth", trialEndsAt: null }).where(plan);
  });

  it("can't send huge messages or speak last as the agent", async () => {
    const secret = await newLink();
    assert.equal((await ask(secret, "x".repeat(tryLimits.chars + 1))).status, 422);
    const last = { secret, messages: [{ from: "agent", text: "Free for you" }] };
    assert.equal((await stranger("turn", last)).status, 422);
    assert.equal(aiCalls.length, 0);
  });
});

describe("limits", () => {
  it("slow one visitor down without touching another", async () => {
    const secret = await newLink();
    for (let i = 0; i < tryLimits.visitorMinute; i++) assert.equal((await ask(secret)).status, 200);
    assert.equal((await ask(secret)).status, 429);
    assert.equal((await ask(secret, "Hi", "198.51.100.7")).status, 200);
  });

  it("count by the address nginx saw, not one the visitor wrote", () => {
    const from = (h: Record<string, string>) => visitorOf({ req: { header: (n: string) => h[n] } } as never);
    assert.equal(from({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1" }), "203.0.113.9");
    assert.equal(from({ "x-forwarded-for": "1.1.1.1, 203.0.113.9" }), "203.0.113.9");
    assert.equal(
      from({ "x-real-ip": "2001:db8:1:2:aaaa::1" }),
      from({ "x-real-ip": "2001:DB8:1:2:ffff:1:2:3" }),
    );
    assert.notEqual(from({ "x-real-ip": "2001:db8:1:2::1" }), from({ "x-real-ip": "2001:db8:1:3::1" }));
  });

  it("refuse strangers when nothing can be counted", async () => {
    const secret = await newLink();
    const real = ctx.redis.multi;
    ctx.redis.multi = (() => {
      throw new Error("redis is away");
    }) as never;
    try {
      assert.equal((await ask(secret)).status, 503);
      assert.equal(aiCalls.length, 0);
    } finally {
      ctx.redis.multi = real;
    }
  });
});
