import assert from "node:assert/strict";
import { after, before, it } from "node:test";

/*
 * The list of calls, on the local drill database: newest first, missed ones by themselves, a page at a time, only
 * from chats the person sees, and who may open what was kept.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-calllog-test-${process.pid}`;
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
const org = `org_cl${T}`;
const branch = `br_cl${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const chat = newId("conversation");
async function person(name: string, roleId?: string) {
  const email = `${name}.${T}@calllog.test`;
  const password = "Calllog-test-1234";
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
const call2 = async (who: string, method: string, path: string, json?: unknown) => {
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

const call = async (n: number, over: Partial<typeof schema.call.$inferInsert> = {}) => {
  const id = `call_cl${T}_${String(n).padStart(3, "0")}`;
  const [at] = await db
    .select({ channel: schema.conversation.channelAccountId })
    .from(schema.conversation)
    .where(eq(schema.conversation.id, chat));
  await db.insert(schema.call).values({
    id,
    organizationId: org,
    branchId: branch,
    channelAccountId: at?.channel ?? "",
    conversationId: chat,
    externalId: id,
    direction: "inbound",
    status: "ended",
    durationSec: 30,
    ringingAt: new Date(Date.now() - n * 60_000),
    ...over,
  });
  return id;
};

it("lists calls, newest first, with who talked and what was kept", async () => {
  const [ben] = await db
    .select()
    .from(schema.user)
    .where(eq(schema.user.email, `ben.${T}@calllog.test`));
  const old = await call(30, { direction: "outbound", status: "missed", durationSec: null });
  const talked = await call(20, {
    answeredByUserId: ben?.id,
    transcript: { text: "Hi", language: "en", durationSec: 30, lines: [] },
  });
  const missed = await call(10, { status: "missed", durationSec: null });
  const { calls, nextBefore } = (await ask("asha", "")).body;
  assert.deepEqual(
    calls.map((c: Any) => c.id),
    [missed, talked, old],
  );
  assert.deepEqual([calls[1].by.name, calls[1].kept, calls[1].durationSec], ["ben", true, 30]);
  assert.deepEqual([calls[0].by, calls[0].kept, calls[0].canOpen], [null, false, true]);
  assert.equal(nextBefore, null);
  // Only customers nobody picked up for: not one they didn't take from us.
  const only = (await ask("asha", "?show=missed")).body.calls;
  assert.deepEqual(
    only.map((c: Any) => c.id),
    [missed],
  );
});

it("goes on where the page before ended", async () => {
  for (let i = 100; i < 152; i++) await call(i);
  const first = (await ask("asha", "")).body;
  assert.equal(first.calls.length, 50);
  const next = (await ask("asha", `?before=${first.nextBefore}`)).body;
  assert.equal(next.calls.length, 5);
  assert.equal(new Set([...first.calls, ...next.calls].map((c: Any) => c.id)).size, 55);
});

it("shows somebody who may only look the calls, but not what was said", async () => {
  const { calls } = (await ask("viewer", "")).body;
  assert.equal(calls.length, 50);
  assert.ok(calls.every((c: Any) => c.canOpen === false));
  assert.equal((await ask("viewer", `/${calls[0].id}/details`)).status, 404);
});

it("keeps to the branch that was asked for", async () => {
  assert.equal((await ask("asha", `?branch=${branch}`)).body.calls.length, 50);
  assert.equal((await ask("asha", "?branch=br_other")).body.calls.length, 0);
});

const ask = (who: string, rest: string) => call2(who, "GET", `/calls${rest}`);
