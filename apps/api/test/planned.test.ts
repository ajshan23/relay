import assert from "node:assert/strict";
import { after, before, it } from "node:test";

/*
 * Planning a reply for later, on the local drill database: who may, until when, and changing it. The worker's side
 * is in apps/worker/test/planned.test.ts.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-plan-test-${process.pid}`;
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_pl${T}`;
const branch = `br_pl${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const chat = newId("conversation");
async function person(name: string, roleId?: string) {
  const email = `${name}.${T}@plan.test`;
  const password = "Plan-test-1234";
  const { user } = await auth.api.signUpEmail({ body: { email, password, name } });
  users.push(user.id);
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, user.id));
  await db.insert(schema.member).values({
    id: newId("member"),
    organizationId: org,
    userId: user.id,
    role: roleId ? "member" : "owner",
    createdAt: new Date(),
  });
  if (roleId)
    await db.insert(schema.memberGrant).values({
      id: newId("memberGrant"),
      organizationId: org,
      userId: user.id,
      roleId,
      allBranches: true,
      branchIds: [],
      allNumbers: true,
      numberIds: [],
    });
  const res = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  await auth.api.setActiveOrganization({
    body: { organizationId: org },
    headers: new Headers({ cookie }),
  });
  cookies[name] = cookie;
}

// biome-ignore lint/suspicious/noExplicitAny: answers of several routes
type Any = any;
const call = async (who: string, method: string, path: string, json?: unknown) => {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { cookie: cookies[who] as string, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, type, body: (type.includes("json") ? await res.json() : null) as Any };
};

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Si", slug: org, createdAt: new Date() });
  const roles = await ensureBuiltInRoles(db, org);
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  await person("asha");
  await person("ben");
  await person("viewer", roles.viewer.id);
  const channel = newId("channelAccount");
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    branchId: branch,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_${T}`,
    displayName: "Main",
    credentials: "test",
    status: "active",
  });
  const contactId = newId("contact");
  await db.insert(schema.contact).values({ id: contactId, organizationId: org, branchId: branch, name: "P" });
  const identity = newId("contactIdentity");
  await db.insert(schema.contactIdentity).values({
    id: identity,
    organizationId: org,
    contactId,
    branchId: branch,
    channelType: "whatsapp",
    scope: "test",
    externalId: `p${T}`,
  });
  await db.insert(schema.conversation).values({
    id: chat,
    organizationId: org,
    branchId: branch,
    channelAccountId: channel,
    contactId,
    contactIdentityId: identity,
    windowExpiresAt: new Date(Date.now() + 3600_000),
  });
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

const path = `/conversations/${chat}/planned`;
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const list = async () => (await call("ben", "GET", path)).body.planned as Any[];

it("keeps a reply for later, for the whole team to see, and it isn't a message yet", async () => {
  const made = await call("asha", "POST", path, { sendAt: inMinutes(30), reply: { text: "See you at 5" } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const [plan] = await list();
  assert.equal(plan.preview.text, "See you at 5");
  assert.equal(plan.by.name, "asha");
  assert.equal(plan.status, "planned");
  const { messages } = (await call("ben", "GET", `/conversations/${chat}/messages`)).body;
  assert.equal(messages.length, 0);
});

it("says no to a time that's over, or after WhatsApp's 24 hours", async () => {
  const late = await call("asha", "POST", path, { sendAt: inMinutes(61), reply: { text: "Hi" } });
  assert.equal(late.status, 409);
  assert.match(late.body.message, /24 hours/);
  assert.equal(
    (await call("asha", "POST", path, { sendAt: inMinutes(-5), reply: { text: "Hi" } })).body.error,
    "bad_time",
  );
  assert.equal(
    (await call("asha", "POST", path, { sendAt: inMinutes(60 * 24 * 400), reply: { text: "Hi" } })).body
      .error,
    "bad_time",
  );
  assert.equal((await call("asha", "POST", path, { sendAt: inMinutes(5) })).status, 422);
  assert.equal((await list()).length, 1);
});

it("can be moved and taken away by a teammate", async () => {
  const [plan] = await list();
  const at = inMinutes(45);
  assert.equal((await call("ben", "PATCH", `${path}/${plan.id}`, { sendAt: at })).status, 200);
  assert.equal((await list())[0].sendAt, at);
  assert.equal((await call("ben", "PATCH", `${path}/${plan.id}`, { sendAt: inMinutes(61) })).status, 409);
  assert.equal((await call("ben", "DELETE", `${path}/${plan.id}`)).status, 204);
  assert.deepEqual(await list(), []);
  assert.equal((await call("ben", "DELETE", `${path}/${plan.id}`)).status, 404);
});

it("can go at once, and one that failed can be tried again", async () => {
  const { id } = (
    await call("asha", "POST", path, {
      sendAt: inMinutes(30),
      onlyIfSilent: true,
      reply: { text: "Still there?" },
    })
  ).body;
  await db
    .update(schema.plannedMessage)
    .set({ status: "failed", reason: "They wrote first, so this stayed here." })
    .where(eq(schema.plannedMessage.id, id));
  const [failed] = await list();
  assert.equal(failed.status, "failed");
  assert.match(failed.reason, /wrote first/);
  assert.equal((await call("ben", "PATCH", `${path}/${id}`, { now: true })).status, 200);
  const [again] = await list();
  assert.deepEqual([again.status, again.reason, again.onlyIfSilent], ["planned", null, false]);
  assert.ok(Date.parse(again.sendAt) <= Date.now());
});

it("isn't for who can't reply", async () => {
  assert.equal((await call("viewer", "GET", path)).status, 403);
  assert.equal(
    (await call("viewer", "POST", path, { sendAt: inMinutes(5), reply: { text: "Hi" } })).status,
    403,
  );
});
