import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/*
 * Moving an automation to another channel, over HTTP, on the local drill database (never real data):
 * a draft just moves; a live one needs the publish permission, a live version that works on the new
 * number, and a yes to new overlaps. One branch with numbers A, B, C and another branch with D.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "only runs on a local database");

const { newId } = await import("@relay/core");
const { emptyDefinition } = await import("@relay/core/automations");
const { createDb, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_mv${T}`;
const branch = `br_mv${T}`;
const other = `br_mw${T}`;
const [A, B, C, D] = ["a", "b", "c", "d"].map((x) => `ch_${x}mv${T}`) as [string, string, string, string];
const template = `tpl_mv${T}`;
const cookie = { owner: "", builder: "" };
const userIds: string[] = [];

type Body = {
  error?: string;
  issues?: { code: string; message: string }[];
  automation?: { id: string; channelAccountId: string; draftRevision: number; status: string };
};
const call = async (as: keyof typeof cookie, method: string, path: string, json?: unknown) => {
  const res = await app.request(`/api/automations${path}?branch=${branch}`, {
    method,
    headers: { cookie: cookie[as], "content-type": "application/json" },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
};

/** An automation on `number` that answers the keyword, published when `live`. */
async function make(number: string, keyword: string, o: { live?: boolean; template?: boolean } = {}) {
  const made = await call("owner", "POST", "", { name: `Auto ${keyword}`, channelAccountId: number });
  assert.equal(made.status, 201);
  const id = made.body.automation?.id as string;
  const def = emptyDefinition({
    type: "message_received",
    mode: "keyword",
    keywords: [keyword],
    match: "exact",
  });
  const draft = {
    ...def,
    nodes: [
      o.template
        ? { id: "m", type: "send_template", version: 1, config: { templateId: template, values: {} } }
        : { id: "m", type: "send_message", version: 1, config: { text: "Hello" } },
      { id: "e", type: "end", version: 1, config: {} },
    ],
    edges: [
      { id: "1", source: "trigger", sourceHandle: "next", target: "m" },
      { id: "2", source: "m", sourceHandle: "next", target: "e" },
    ],
  };
  const saved = await call("owner", "PATCH", `/${id}`, { revision: 1, draft });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  if (o.live) {
    const pub = await call("owner", "POST", `/${id}/publish`, { acknowledgeWarnings: true });
    assert.equal(pub.status, 200, JSON.stringify(pub.body));
  }
  return id;
}
const row = async (id: string) => {
  const [r] = await db.select().from(schema.automation).where(eq(schema.automation.id, id));
  assert.ok(r);
  return r;
};
const move = async (as: keyof typeof cookie, id: string, to: string, extra: object = {}) =>
  call(as, "PATCH", `/${id}`, { revision: (await row(id)).draftRevision, channelAccountId: to, ...extra });

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Move test", slug: `move-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "pro" });
  await db.insert(schema.branch).values([
    { id: branch, organizationId: org, name: "Main", slug: "main" },
    { id: other, organizationId: org, name: "Other", slug: "other" },
  ]);
  for (const id of [A, B, C, D])
    await db.insert(schema.channelAccount).values({
      id,
      organizationId: org,
      type: "whatsapp",
      provider: "meta",
      externalId: `pn_${id}`,
      displayName: id,
      credentials: "test",
      status: "active",
      branchId: id === D ? other : branch,
      providerMeta: { wabaId: `waba_${T}` },
    });
  // Approved on A only; on B it is still in review, on C it was never sent.
  await db.insert(schema.messageTemplate).values({
    id: template,
    organizationId: org,
    name: "Reminder",
    slug: `reminder_${T}`,
    purpose: "utility",
    content: { body: "See you soon", buttons: [] } as never,
  });
  await db.insert(schema.templateChannel).values([
    {
      id: `tc_a${T}`,
      organizationId: org,
      templateId: template,
      channelAccountId: A,
      scope: `a_${T}`,
      status: "ready",
    },
    {
      id: `tc_b${T}`,
      organizationId: org,
      templateId: template,
      channelAccountId: B,
      scope: `b_${T}`,
      status: "in_review",
    },
  ]);
  // Can build automations, can't publish them.
  const builderRole = newId("role");
  await db.insert(schema.role).values({
    id: builderRole,
    organizationId: org,
    name: "Builder",
    permissions: ["automations.view", "automations.manage"],
  });
  for (const w of ["owner", "builder"] as const) {
    const email = `${w}.mv${T}@access.test`;
    const password = `Move-test-${T}`;
    const { user } = await auth.api.signUpEmail({ body: { email, password, name: w } });
    userIds.push(user.id);
    await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
    await db.insert(schema.member).values({
      id: newId("member"),
      organizationId: org,
      userId: user.id,
      role: w === "owner" ? "owner" : "member",
      createdAt: new Date(),
    });
    if (w === "builder")
      await db.insert(schema.memberGrant).values({
        id: newId("memberGrant"),
        organizationId: org,
        userId: user.id,
        roleId: builderRole,
        allBranches: false,
        branchIds: [branch],
        allNumbers: true,
        numberIds: [],
      });
    const res = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
    cookie[w] = res.headers
      .getSetCookie()
      .map((x) => x.split(";")[0])
      .join("; ");
  }
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of userIds) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  process.exit();
});

describe("moving an automation to another channel", () => {
  it("moves a live one, which stays live on the same version", async () => {
    const id = await make(A, "one", { live: true });
    const was = await row(id);
    const r = await move("owner", id, B);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const now = await row(id);
    assert.equal(now.channelAccountId, B);
    assert.equal(now.status, "live");
    assert.equal(now.liveVersionId, was.liveVersionId);
  });

  it("refuses a live one whose template isn't approved, or isn't there, on the new number", async () => {
    const id = await make(A, "two", { live: true, template: true });
    for (const [to, code] of [
      [B, "TEMPLATE_NOT_READY"],
      [C, "TEMPLATE_MISSING"],
    ] as const) {
      const r = await move("owner", id, to, { acknowledgeWarnings: true });
      assert.equal(r.status, 422);
      assert.equal(r.body.error, "has_errors");
      assert.deepEqual(
        r.body.issues?.map((i) => i.code),
        [code],
      );
    }
    const missing = await move("owner", id, C);
    assert.equal(missing.body.issues?.[0]?.message, "The template “Reminder” isn't on this number.");
    assert.equal((await row(id)).channelAccountId, A);
  });

  it("asks first when it would overlap with a live automation there", async () => {
    await make(C, "three", { live: true });
    const id = await make(A, "three", { live: true });
    const asked = await move("owner", id, C);
    assert.equal(asked.status, 409);
    assert.equal(asked.body.error, "has_warnings");
    assert.deepEqual(
      asked.body.issues?.map((i) => i.code),
      ["OVERLAP"],
    );
    assert.equal((await row(id)).channelAccountId, A);
    assert.equal((await move("owner", id, C, { acknowledgeWarnings: true })).status, 200);
    assert.equal((await row(id)).channelAccountId, C);
  });

  it("checks the live version, not the draft", async () => {
    const id = await make(A, "four", { live: true, template: true });
    // The draft no longer uses the template, but customers still get the live version.
    const r = await row(id);
    const draft = structuredClone(r.draft);
    draft.nodes[0] = { id: "m", type: "send_message", version: 1, config: { text: "Hello" } };
    assert.equal((await call("owner", "PATCH", `/${id}`, { revision: r.draftRevision, draft })).status, 200);
    assert.equal((await move("owner", id, B)).status, 422);
  });

  it("lets someone who can't publish move a draft, but not a live one", async () => {
    const live = await make(A, "five", { live: true });
    assert.equal((await move("builder", live, B)).status, 403);
    assert.equal((await row(live)).channelAccountId, A);
    const draft = await make(A, "six");
    assert.equal((await move("builder", draft, B)).status, 200);
    // Their other edits to a live automation's draft still work.
    const r = await row(live);
    assert.equal(
      (await call("builder", "PATCH", `/${live}`, { revision: r.draftRevision, name: "New" })).status,
      200,
    );
  });

  it("refuses another branch's number and an old revision", async () => {
    const id = await make(A, "seven", { live: true });
    assert.equal((await move("owner", id, D)).body.error, "wrong_number");
    assert.equal((await move("owner", id, B, { revision: 0 })).body.error, "stale_revision");
    assert.equal((await row(id)).channelAccountId, A);
  });
});
