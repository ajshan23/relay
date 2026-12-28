import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/*
 * One template name per language in a business, on the local drill database (never real data or Meta).
 * Run: npx tsx --env-file=../../.env --test test/template-names.test.ts
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, inArray, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_tn${T}`;
const [marina, jbr] = [`br_tn1${T}`, `br_tn2${T}`];
const jbrNumber = `ch_tn${T}`;
const PASSWORD = "Names-test-1234";
const users: string[] = [];

type Reply = { status: number; error?: string; message?: string; id: string; name: string; slug: string };
type Who = "owner" | "manager";
const cookies = {} as Record<Who, string>;

async function call(who: Who, method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await app.request(`/api/templates${path}`, {
    method,
    headers: { cookie: cookies[who], "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as { error?: string; message?: string; template?: Reply };
  return { ...(json.template as Reply), status: res.status, error: json.error, message: json.message };
}
const input = (name: string, language = "en", body = "Your trial has ended.") => ({
  name,
  language,
  purpose: "updates",
  content: { header: null, body, footer: null, buttons: [] },
  variables: [],
});
const create = (name: string, language?: string, who: Who = "owner") =>
  call(who, "POST", "", input(name, language));

async function person(who: Who) {
  const email = `${who}.${T}@names.test`;
  const r = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: who } });
  users.push(r.user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, r.user.id));
  await db.insert(schema.member).values({
    id: newId("member"),
    organizationId: org,
    userId: r.user.id,
    role: who === "owner" ? "owner" : "member",
    createdAt: new Date(),
  });
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
  cookies[who] = cookie;
  return r.user.id;
}

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Names test", slug: `names-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "pro" });
  await db.insert(schema.branch).values([
    { id: marina, organizationId: org, name: "Marina", slug: `tn1-${T}`, timezone: "Asia/Dubai" },
    { id: jbr, organizationId: org, name: "JBR", slug: `tn2-${T}`, timezone: "Asia/Dubai" },
  ]);
  await db.insert(schema.channelAccount).values({
    id: jbrNumber,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn${jbrNumber}`,
    displayName: "JBR",
    credentials: "test",
    status: "active",
    branchId: jbr,
    providerMeta: { wabaId: `waba${T}` },
  });
  const roles = await ensureBuiltInRoles(db, org);
  await person("owner");
  const managerId = await person("manager");
  await db.insert(schema.memberGrant).values({
    id: newId("memberGrant"),
    organizationId: org,
    userId: managerId,
    roleId: roles.manager.id,
    allBranches: false,
    branchIds: [marina],
    allNumbers: true,
    numberIds: [],
  });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.delete(schema.user).where(inArray(schema.user.id, users));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  process.exit(0);
});

describe("template names", () => {
  it("a second template can't take a name, however it's written", async () => {
    const first = await create("Trial ended");
    assert.equal(first.status, 201);
    for (const name of ["Trial ended", "trial_ended", "  TRIAL  ended! "]) {
      const r = await create(name);
      assert.equal(r.status, 409, name);
      assert.equal(r.error, "name_taken");
      assert.match(r.message ?? "", /already have a template called “Trial ended”/);
    }
  });

  it("another language may have the same name; names in other scripts are told apart", async () => {
    assert.equal((await create("Trial ended", "ar")).status, 201);
    assert.equal((await create("تذكير بالموعد", "ar")).status, 201);
    assert.equal((await create("انتهت التجربة", "ar")).status, 201);
    assert.equal((await create("انتهت  التجربة", "ar")).status, 409);
  });

  it("renaming or changing language can't make a second one either", async () => {
    const t = await create("Payment due");
    assert.equal((await call("owner", "PATCH", `/${t.id}`, input("trial ended"))).status, 409);
    assert.equal((await call("owner", "PATCH", `/${t.id}`, input("Trial ended", "ar"))).status, 409);
    assert.equal((await call("owner", "GET", `/${t.id}`)).name, "Payment due");
    const kept = await call("owner", "PATCH", `/${t.id}`, input("Payment due", "en", "Please pay."));
    assert.equal(kept.status, 200);
    assert.equal((await call("owner", "PATCH", `/${t.id}`, input("Payment late"))).status, 200);
    assert.equal((await create("Payment due")).status, 201);
  });

  it("two that shared a name from before can still be changed", async () => {
    const ids = [newId("template"), newId("template")] as const;
    await db.insert(schema.messageTemplate).values(
      ids.map((id, i) => ({
        id,
        organizationId: org,
        name: "plan_renewal",
        slug: i ? "plan_renewal_2" : "plan_renewal",
        purpose: "updates",
        content: { header: null, body: "Soon.", footer: null, buttons: [] },
        variables: [],
      })),
    );
    const same = await call("owner", "PATCH", `/${ids[1]}`, input("plan_renewal", "en", "Renews soon."));
    assert.equal(same.status, 200);
    assert.equal((await call("owner", "PATCH", `/${ids[1]}`, input("Plan renewal, last"))).status, 200);
    assert.equal((await call("owner", "PATCH", `/${ids[1]}`, input("plan_renewal"))).status, 409);
  });

  it("copies get names of their own", async () => {
    const t = await create("Welcome");
    const one = await call("owner", "POST", `/${t.id}/duplicate`);
    const two = await call("owner", "POST", `/${t.id}/duplicate`);
    const three = await call("owner", "POST", `/${one.id}/duplicate`);
    assert.deepEqual(
      [one.name, two.name, three.name],
      ["Welcome (copy)", "Welcome (copy 2)", "Welcome (copy 3)"],
    );
  });

  it("the same name sent several times at once makes one template", async () => {
    for (let round = 1; round <= 15; round++) {
      const all = await Promise.all([1, 2, 3, 4].map(() => create(`Double click ${round}`)));
      assert.deepEqual(all.map((r) => r.status).sort(), [201, 409, 409, 409]);
    }
    // Two templates renamed to one name at once.
    const two = await Promise.all([create("First"), create("Second")]);
    const renamed = await Promise.all(two.map((r) => call("owner", "PATCH", `/${r.id}`, input("Third"))));
    assert.deepEqual(renamed.map((r) => r.status).sort(), [200, 409]);
  });

  it("someone who can't see the other template is told without its details", async () => {
    const t = await create("Pool party");
    await db.insert(schema.templateChannel).values({
      id: newId("templateChannel"),
      organizationId: org,
      templateId: t.id,
      channelAccountId: jbrNumber,
      scope: `waba:waba${T}`,
      status: "ready",
    });
    assert.equal((await call("manager", "GET", `/${t.id}`)).status, 404);
    const r = await create("pool party", "en", "manager");
    assert.equal(r.status, 409);
    assert.match(r.message ?? "", /on a number you don't manage/);
    assert.doesNotMatch(r.message ?? "", /Pool party/);
  });
});
