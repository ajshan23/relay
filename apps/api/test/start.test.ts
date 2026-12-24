import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * A business's first day through the API, on the local drill database: starting a reading, its limits,
 * who may do it, adding what was found to the catalogue, and going live with a clear answer to "who
 * does she answer?". The queue is a fake: nothing is read and no AI is called.
 * Run: tsx --test test/start.test.ts (with BETTER_AUTH_SECRET and REDIS_URL set)
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.OPENAI_API_KEY ??= "test-key-never-used";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { learnLimits } = await import("@relay/core/learn");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const jobs: { name: string; data: unknown }[] = [];
const fakeQueue = {
  name: "fake",
  add: async (name: string, data: unknown) => {
    jobs.push({ name, data });
  },
};
Object.assign(ctx.queues, { learn: fakeQueue, catalog: fakeQueue, knowledge: fakeQueue });
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_st${T}`;
const other = `org_so${T}`;
const branch = `br_st${T}`;
const otherBranch = `br_so${T}`;
const PASSWORD = "First-day-test-1234";
const users: string[] = [];
let owner = "";
let viewer = "";

async function signIn(role: "owner" | "member", who: string = role) {
  const email = `${who}.${T}@firstday.test`;
  const { user } = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: role } });
  users.push(user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId: user.id, role, createdAt: new Date() });
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
  return { cookie, id: user.id };
}

type Reply = Record<string, unknown> & { error?: string; message?: string };
async function call(
  path: string,
  init: { json?: unknown; body?: FormData; cookie?: string; method?: string } = {},
) {
  const res = await app.request(`/api${path}${path.includes("?") ? "&" : "?"}branch=${branch}`, {
    method: init.method ?? (init.json || init.body ? "POST" : "GET"),
    headers: {
      cookie: init.cookie ?? owner,
      ...(init.json ? { "content-type": "application/json" } : {}),
    },
    body: init.json ? JSON.stringify(init.json) : init.body,
  });
  return { status: res.status, body: (await res.json()) as Reply };
}
const website = (url: string, cookie?: string) =>
  call("/start/learn", { json: { kind: "website", url }, cookie });
const finish = (set: Partial<typeof schema.learnRun.$inferInsert> = { status: "ready" }) =>
  db.update(schema.learnRun).set(set).where(eq(schema.learnRun.branchId, branch));

before(async () => {
  for (const [id, b] of [
    [org, branch],
    [other, otherBranch],
  ] as const) {
    await db.insert(schema.organization).values({ id, name: "First day", slug: id, createdAt: new Date() });
    await db.insert(schema.organizationPlan).values({ organizationId: id, plan: "growth" });
    await db
      .insert(schema.branch)
      .values({ id: b, organizationId: id, name: "Main", slug: "main", timezone: "Asia/Dubai" });
    await ensureBuiltInRoles(db, id);
  }
  owner = (await signIn("owner")).cookie;
  const v = await signIn("member");
  viewer = v.cookie;
  const roles = await db.select().from(schema.role).where(eq(schema.role.organizationId, org));
  const viewerRole = roles.find((r) => r.builtIn === "viewer");
  assert.ok(viewerRole);
  await db.insert(schema.memberGrant).values({
    id: newId("memberGrant"),
    organizationId: org,
    userId: v.id,
    roleId: viewerRole.id,
    allBranches: true,
    allNumbers: true,
  });
});
beforeEach(async () => {
  jobs.length = 0;
  await db.delete(schema.learnRun).where(eq(schema.learnRun.organizationId, org));
  await db.delete(schema.aiAgent).where(eq(schema.aiAgent.organizationId, org));
  await db.delete(schema.knowledgeSource).where(eq(schema.knowledgeSource.organizationId, org));
});
after(async () => {
  for (const id of [org, other]) await db.delete(schema.organization).where(eq(schema.organization.id, id));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  // The app's own connections would keep this process alive.
  setTimeout(() => process.exit(), 200).unref();
});

describe("starting to learn", () => {
  it("makes the first agent and queues the reading, once", async () => {
    const r = await website("lumendental.com");
    assert.equal(r.status, 201);
    assert.equal(jobs.length, 1);
    const [run] = await db.select().from(schema.learnRun).where(eq(schema.learnRun.branchId, branch));
    assert.deepEqual([run?.url, run?.status], ["https://lumendental.com/", "queued"]);
    const agents = await db.select().from(schema.aiAgent).where(eq(schema.aiAgent.branchId, branch));
    assert.deepEqual([agents.length, agents[0]?.id, agents[0]?.status], [1, run?.agentId, "draft"]);
    // A second click while it reads.
    assert.equal((await website("lumendental.com")).status, 409);
    await finish();
    assert.equal((await website("lumendental.com")).status, 201);
    assert.equal(
      (await db.select().from(schema.aiAgent).where(eq(schema.aiAgent.branchId, branch))).length,
      1,
    );
  });

  it("refuses what can't be read, in words", async () => {
    for (const [url, code] of [
      ["not a site", "bad_address"],
      ["https://me:pw@lumen.com", "bad_address"],
      ["instagram.com/lumen", "social_page"],
    ] as const) {
      const r = await website(url);
      assert.deepEqual([r.status, r.body.error], [422, code]);
      assert.ok(r.body.message);
    }
    assert.equal((await call("/start/learn", { json: { kind: "text", text: "hi" } })).status, 422);
    const form = new FormData();
    form.append("file", new File(["x"], "virus.exe"));
    assert.equal((await call("/start/files", { body: form })).status, 415);
    assert.equal(jobs.length, 0);
  });

  it("only for people who may teach her", async () => {
    assert.equal((await website("lumen.com", viewer)).status, 403);
    assert.equal((await call("/start/stop", { json: {}, cookie: viewer })).status, 403);
    assert.equal((await call("/start/services", { json: { names: ["x"] }, cookie: viewer })).status, 403);
    assert.equal((await call("/start", { cookie: "none=1" })).status, 401);
    const seen = await call("/start", { cookie: viewer });
    assert.deepEqual([seen.status, seen.body.canManage], [200, false]);
  });

  it("stays inside the business", async () => {
    const res = await app.request(`/api/start?branch=${otherBranch}`, { headers: { cookie: owner } });
    assert.ok([403, 404].includes(res.status));
  });

  it("has a daily limit", async () => {
    await db.insert(schema.learnRun).values(
      Array.from({ length: learnLimits.runsPerDay }, () => ({
        id: newId("learnRun"),
        organizationId: org,
        branchId: branch,
        kind: "website" as const,
        status: "ready" as const,
      })),
    );
    assert.equal((await website("lumen.com")).status, 429);
  });

  it("ends a reading that was lost, so another can start", async () => {
    await website("lumen.com");
    await finish({ updatedAt: new Date(Date.now() - 10 * 60_000) });
    const s = await call("/start");
    assert.equal((s.body.run as { status: string }).status, "failed");
    assert.equal((await website("lumen.com")).status, 201);
  });

  it("keeps what she knew when a later try fails", async () => {
    await website("lumen.com");
    await finish({ status: "ready", facts: { summary: "A clinic" } as never });
    await website("other.com");
    await db
      .update(schema.learnRun)
      .set({ status: "failed", errorCode: "blocked" })
      .where(eq(schema.learnRun.url, "https://other.com/"));
    const { body } = await call("/start");
    assert.equal((body.run as { errorCode: string }).errorCode, "blocked");
    assert.equal((body.before as { facts: { summary: string } }).facts.summary, "A clinic");
  });
});

describe("adding what was found to the catalogue", () => {
  it("adds the picked ones once, and never a 'from' price as an exact one", async () => {
    await website("lumen.com");
    const service = { currency: "AED", durationMinutes: null, source: null };
    await finish({
      status: "ready",
      facts: {
        summary: "",
        sells: "service",
        job: "front_desk",
        hours: [],
        hoursText: null,
        address: null,
        phone: null,
        questions: [],
        missing: [],
        tried: true,
        services: [
          { ...service, name: "Cleaning", price: 250, priceText: "AED 250", durationMinutes: 30 },
          { ...service, name: "Implant", price: null, priceText: "from AED 1,905" },
          { ...service, name: "Whitening", price: 900, priceText: null },
        ],
      },
    });
    const names = ["Cleaning", "Implant", "Not found by anyone"];
    assert.deepEqual((await call("/start/services", { json: { names } })).body, { added: 2 });
    assert.deepEqual((await call("/start/services", { json: { names } })).body, { added: 0 });
    const items = await db.select().from(schema.catalogItem).where(eq(schema.catalogItem.branchId, branch));
    const variants = await db
      .select()
      .from(schema.catalogVariant)
      .where(eq(schema.catalogVariant.branchId, branch));
    const priceOf = (title: string) => {
      const item = items.find((i) => i.title === title);
      const v = variants.find((x) => x.itemId === item?.id);
      return [v?.priceMinor, v?.currency, v?.durationMinutes, v?.bookable, item?.description];
    };
    assert.equal(items.length, 2);
    assert.deepEqual(priceOf("Cleaning"), [25_000, "AED", 30, false, ""]);
    assert.deepEqual(priceOf("Implant"), [null, "AED", null, false, "Price: from AED 1,905"]);
  });
});

describe("going live", () => {
  it("saves who she answers together with going live", async () => {
    await website("lumen.com");
    const [agent] = await db.select().from(schema.aiAgent).where(eq(schema.aiAgent.branchId, branch));
    assert.ok(agent);
    await db.update(schema.aiAgent).set({ role: "Front desk" }).where(eq(schema.aiAgent.id, agent.id));
    const r = await call(`/agents/${agent.id}/status`, { json: { status: "live", answerUnclaimed: true } });
    const saved = r.body.agent as { status: string; answerUnclaimed: boolean };
    assert.deepEqual([saved.status, saved.answerUnclaimed], ["live", true]);
    // Pausing leaves the choice as it was; so does an older screen that doesn't send it.
    const p = await call(`/agents/${agent.id}/status`, { json: { status: "paused" } });
    assert.equal((p.body.agent as { answerUnclaimed: boolean }).answerUnclaimed, true);
    const { body } = await call("/start");
    assert.ok((body.steps as Record<string, string>).live);
  });
});

describe("testing on the real number", () => {
  const testing = (id: string, method = "GET", cookie = owner, more = "") =>
    call(`/agents/${id}/testing${more}`, { method, cookie });
  async function readyAgent() {
    await website("lumen.com");
    const [agent] = await db.select().from(schema.aiAgent).where(eq(schema.aiAgent.branchId, branch));
    assert.ok(agent);
    await db.update(schema.aiAgent).set({ role: "Front desk" }).where(eq(schema.aiAgent.id, agent.id));
    return agent.id;
  }
  const number = `ch_st${T}`;
  const connect = (status: "active" | "disconnected" = "active") =>
    db
      .insert(schema.channelAccount)
      .values({
        id: number,
        organizationId: org,
        type: "whatsapp",
        provider: "meta",
        externalId: number,
        displayName: "Lumen",
        displayPhone: "+971 4 123 4567",
        credentials: "x",
        branchId: branch,
        status,
      })
      .onConflictDoUpdate({ target: schema.channelAccount.id, set: { status } });

  it("needs a job, a number and someone who may change her", async () => {
    await website("lumen.com");
    const [agent] = await db.select().from(schema.aiAgent).where(eq(schema.aiAgent.branchId, branch));
    const id = agent?.id ?? "";
    assert.equal((await testing(id, "POST")).body.error, "not_ready");
    await db.update(schema.aiAgent).set({ role: "Front desk" }).where(eq(schema.aiAgent.id, id));
    await connect("disconnected");
    assert.equal((await testing(id, "POST")).body.error, "no_number");
    for (const m of ["GET", "POST", "DELETE"]) assert.equal((await testing(id, m, viewer)).status, 403);
  });

  it("gives a link with a code, the same until it runs out, and shows the code nowhere else", async () => {
    const id = await readyAgent();
    await connect();
    const first = (await testing(id, "POST")).body as { code: string; numbers: { link: string }[] };
    assert.match(first.code, /^\d{6}$/);
    const link = new URL(first.numbers[0]?.link ?? "");
    assert.equal(link.pathname, "/97141234567");
    assert.ok(link.searchParams.get("text")?.includes(first.code));
    assert.equal((await testing(id, "POST")).body.code, first.code);
    await db
      .update(schema.aiAgent)
      .set({ testCodeExpiresAt: new Date(0) })
      .where(eq(schema.aiAgent.id, id));
    assert.equal((await testing(id)).body.code, null);
    const next = (await testing(id, "POST")).body.code as string;
    const seen = JSON.stringify((await call("/agents", { cookie: viewer })).body);
    assert.ok(seen.includes(id) && !seen.includes(next) && !seen.includes("testCode"));
  });

  it("ends when she goes live, is stopped, and never takes a live agent off customers", async () => {
    const id = await readyAgent();
    await connect();
    await testing(id, "POST");
    const live = await call(`/agents/${id}/status`, {
      json: { status: "live", answerUnclaimed: true, afterHours: true },
    });
    const agent = live.body.agent as { status: string; afterHours: boolean };
    assert.deepEqual([agent.status, agent.afterHours], ["live", true]);
    assert.equal((await testing(id)).body.code, null);
    assert.equal((await testing(id, "POST")).body.error, "already_live");
    // Stopping a test that isn't running doesn't touch a live agent.
    await testing(id, "DELETE");
    const [row] = await db.select().from(schema.aiAgent).where(eq(schema.aiAgent.id, id));
    assert.equal(row?.status, "live");
    await db.update(schema.aiAgent).set({ status: "paused" }).where(eq(schema.aiAgent.id, id));
    await testing(id, "POST");
    await testing(id, "DELETE");
    const [stopped] = await db.select().from(schema.aiAgent).where(eq(schema.aiAgent.id, id));
    assert.deepEqual([stopped?.status, stopped?.testCode], ["draft", null]);
  });
});

describe("learning from the team's own chats", () => {
  const L = schema.chatLesson;
  const R = schema.chatLessonRun;
  const channel = `ch_cl${T}`;
  let agentId = "";
  let runId = "";
  const lessons = (cookie?: string) => call("/agents/lessons", { cookie });
  const start = (cookie?: string, json: unknown = { agentId, agreed: true }) =>
    call("/agents/lessons", { json, cookie });
  const decide = (id: string, json: unknown, cookie?: string) =>
    call(`/agents/lessons/${id}`, { json, cookie });
  async function suggest(question: string, set: Partial<typeof L.$inferInsert> = {}) {
    const id = newId("chatLesson");
    const at = { organizationId: org, branchId: branch };
    await db.insert(L).values({ id, runId, ...at, question, answer: "AED 300", chats: 12, ...set });
    return id;
  }

  /** `n` chats someone from the team answered. */
  async function chats(n: number) {
    const ids = Array.from({ length: n }, (_, i) => `${T}${i}`);
    const at = { organizationId: org, branchId: branch };
    await db.insert(schema.contact).values(ids.map((k) => ({ id: `ct_${k}`, ...at })));
    await db.insert(schema.contactIdentity).values(
      ids.map(
        (k) =>
          ({
            id: `ci_${k}`,
            ...at,
            contactId: `ct_${k}`,
            channelType: "whatsapp",
            scope: channel,
            externalId: k,
          }) as never,
      ),
    );
    await db.insert(schema.conversation).values(
      ids.map(
        (k) =>
          ({
            id: `cv_${k}`,
            ...at,
            channelAccountId: channel,
            contactId: `ct_${k}`,
            contactIdentityId: `ci_${k}`,
            lastMessageAt: new Date(),
          }) as never,
      ),
    );
    await db.insert(schema.message).values(
      ids.map((k) => ({
        id: `ms_${k}`,
        organizationId: org,
        conversationId: `cv_${k}`,
        channelAccountId: channel,
        direction: "outbound" as const,
        senderType: "user" as const,
        type: "text",
        content: { type: "text", text: "AED 300" },
        status: "sent" as const,
        sentAt: new Date(),
      })),
    );
  }

  beforeEach(async () => {
    await db.delete(schema.contact).where(eq(schema.contact.organizationId, org));
    await db.delete(schema.channelAccount).where(eq(schema.channelAccount.id, channel));
    await db.delete(R).where(eq(R.organizationId, org));
    await db.insert(schema.channelAccount).values({
      id: channel,
      organizationId: org,
      branchId: branch,
      type: "whatsapp",
      provider: "fake",
      displayName: "Lumen",
      externalId: channel,
      status: "active",
      credentials: "none",
    } as never);
    agentId = newId("aiAgent");
    await db.insert(schema.aiAgent).values({
      id: agentId,
      organizationId: org,
      branchId: branch,
      handoff: { when: "", assignToUserId: null, message: "" },
    });
    runId = newId("chatLessonRun");
  });
  const finished = () =>
    db.insert(R).values({ id: runId, organizationId: org, branchId: branch, agentId, status: "ready" });

  it("starts only with enough chats and a clear yes, once", async () => {
    await chats(19);
    assert.deepEqual([(await lessons()).body.chats, (await lessons()).body.enough], [19, false]);
    assert.equal((await start()).body.error, "too_few");
    assert.equal((await call("/start")).body.oldChats, false);
    await db.delete(schema.contact).where(eq(schema.contact.organizationId, org));
    await chats(20);
    assert.equal((await call("/start")).body.oldChats, true);
    assert.equal((await start(owner, { agentId })).status, 422);
    assert.equal((await start(owner, { agentId: "agt_nope", agreed: true })).status, 404);
    assert.equal(jobs.length, 0);
    assert.equal((await start()).status, 201);
    assert.deepEqual(
      jobs.map((j) => j.name),
      ["chats"],
    );
    assert.equal((await start()).status, 409);
    assert.equal((await call("/start")).body.oldChats, false);
    const [run] = await db.select().from(R).where(eq(R.branchId, branch));
    assert.ok(run?.createdByUserId);
    await call("/agents/lessons/stop", { json: {} });
    assert.equal(((await lessons()).body.run as { status: string }).status, "failed");
    // Three a day.
    assert.equal((await start()).status, 201);
    await call("/agents/lessons/stop", { json: {} });
    assert.equal((await start()).status, 201);
    await call("/agents/lessons/stop", { json: {} });
    assert.equal((await start()).status, 429);
  });

  it("teaches the agent only what is kept, once, as someone changed it", async () => {
    await finished();
    const id = await suggest("How much is cleaning?");
    await suggest("Where are you?", { status: "known", chats: 30 });
    const seen = (await lessons()).body as { lessons: { id: string }[]; known: unknown[] };
    assert.deepEqual([seen.lessons.map((l) => l.id), seen.known.length], [[id], 1]);
    const keep = { action: "keep", question: "Cleaning price?", answer: "AED 320" };
    const both = await Promise.all([decide(id, keep), decide(id, keep)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 404]);
    const sources = await db
      .select()
      .from(schema.knowledgeSource)
      .where(eq(schema.knowledgeSource.organizationId, org));
    assert.deepEqual(
      sources.map((s) => [s.kind, s.qa]),
      [["qa", { question: "Cleaning price?", answer: "AED 320" }]],
    );
    assert.deepEqual(
      jobs.map((j) => j.name),
      ["index"],
    );
    const [row] = await db.select().from(L).where(eq(L.id, id));
    assert.deepEqual([row?.status, row?.sourceId, !!row?.decidedByUserId], ["kept", sources[0]?.id, true]);
  });

  it("skips, and takes a skip back", async () => {
    await finished();
    const id = await suggest("How much is cleaning?");
    assert.equal((await decide(id, { action: "skip" })).status, 200);
    assert.deepEqual((await lessons()).body.lessons, []);
    assert.equal((await decide(id, { action: "undo" })).status, 200);
    assert.equal(((await lessons()).body.lessons as unknown[]).length, 1);
    assert.equal((await decide(id, { action: "keep", question: "Hm?", answer: " " })).status, 422);
  });

  it("is only for people who may change the agent and see every chat", async () => {
    await chats(20);
    await finished();
    const id = await suggest("How much is cleaning?");
    const m = await signIn("member", "teacher");
    const roleId = newId("role");
    const grant = (permissions: string[]) =>
      db
        .insert(schema.role)
        .values({ id: roleId, organizationId: org, name: `Teacher ${T}`, permissions } as never)
        .onConflictDoUpdate({ target: schema.role.id, set: { permissions } as never });
    await grant(["agent.view", "agent.manage", "chats.view"]);
    await db.insert(schema.memberGrant).values({
      id: newId("memberGrant"),
      organizationId: org,
      userId: m.id,
      roleId,
      allBranches: true,
      allNumbers: true,
    });
    for (const cookie of [viewer, m.cookie]) {
      assert.deepEqual((await lessons(cookie)).body, { allowed: false });
      assert.equal((await start(cookie)).status, 403);
      assert.equal((await decide(id, { action: "skip" }, cookie)).status, 403);
      assert.equal((await call("/start", { cookie })).body.oldChats, false);
    }
    await grant(["agent.view", "agent.manage", "chats.view_all"]);
    assert.equal((await lessons(m.cookie)).body.allowed, true);
    // Another business's suggestion can't be reached.
    const far = newId("chatLessonRun");
    await db.insert(R).values({ id: far, organizationId: other, branchId: otherBranch, status: "ready" });
    const farId = newId("chatLesson");
    await db.insert(L).values({
      id: farId,
      runId: far,
      organizationId: other,
      branchId: otherBranch,
      question: "Theirs?",
      answer: "x",
      chats: 5,
    });
    assert.equal((await decide(farId, { action: "skip" })).status, 404);
  });
});
