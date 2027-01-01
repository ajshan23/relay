import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/*
 * A branch's place and sending a pin, on the local drill database; and short map links, which are followed from one
 * map address to the next and nowhere else.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
process.env.STORAGE_DRIVER = "local";
process.env.MEDIA_DIR = `/tmp/relay-place-test-${process.pid}`;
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
const org = `org_lo${T}`;
const branch = `br_lo${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};
const chat = newId("conversation");
async function person(name: string, roleId?: string) {
  const email = `${name}.${T}@place.test`;
  const password = "Place-test-1234";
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
const { resolveMapLink } = await import("../src/modules/places/routes");

const clinic = { name: "Lumen Dental", address: "MG Road, Kochi", latitude: 9.9312, longitude: 76.2673 };

it("keeps where a branch is, set by who may change the branch", async () => {
  assert.equal((await call2("viewer", "PATCH", `/branches/${branch}`, { place: clinic })).status, 403);
  assert.equal(
    (await call2("asha", "PATCH", `/branches/${branch}`, { place: { ...clinic, latitude: 95 } })).status,
    422,
  );
  assert.equal((await call2("asha", "PATCH", `/branches/${branch}`, { place: clinic })).status, 200);
  const me = (await call2("viewer", "GET", "/me")).body;
  assert.deepEqual(me.branches[0].place, clinic);
  // Changing something else leaves it.
  await call2("asha", "PATCH", `/branches/${branch}`, { name: "Kochi" });
  assert.deepEqual((await call2("asha", "GET", "/me")).body.branches[0].place, clinic);
});

it("sends a pin, as the worker and the website know it", async () => {
  const sent = await call2("asha", "POST", `/conversations/${chat}/messages`, { location: clinic });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  assert.equal(sent.body.message.type, "location");
  assert.deepEqual(sent.body.message.content, { type: "location", ...clinic });
  const here = { name: null, address: null, latitude: 9.9, longitude: 76.2 };
  assert.equal(
    (await call2("asha", "POST", `/conversations/${chat}/messages`, { location: here })).status,
    201,
  );
  assert.equal(
    (
      await call2("asha", "POST", `/conversations/${chat}/messages`, {
        location: { ...here, longitude: 200 },
      })
    ).status,
    422,
  );
});

it("doesn't send one where the channel has none", async () => {
  const [row] = await db
    .select({ id: schema.conversation.channelAccountId })
    .from(schema.conversation)
    .where(eq(schema.conversation.id, chat));
  const type = (t: "webchat" | "whatsapp") =>
    db
      .update(schema.channelAccount)
      .set({ type: t })
      .where(eq(schema.channelAccount.id, row?.id ?? ""));
  await type("webchat");
  const res = await call2("asha", "POST", `/conversations/${chat}/messages`, { location: clinic });
  await type("whatsapp");
  assert.equal(res.status, 422);
  assert.equal(res.body.error, "unsupported_type");
});

describe("short links", () => {
  const walk = (steps: Record<string, string | null>) => {
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(String(url));
      const to = steps[String(url)];
      return new Response(null, { status: to ? 302 : 200, headers: to ? { location: to } : {} });
    }) as unknown as typeof fetch;
    return { asked, fetcher };
  };
  const start = "https://maps.app.goo.gl/abc";

  it("are followed to the pin", async () => {
    const { asked, fetcher } = walk({
      [start]: "https://www.google.com/maps/place/Lumen/@9.9,76.2,17z/data=!8m2!3d9.9312!4d76.2673",
    });
    assert.deepEqual(await resolveMapLink(`Lumen\n${start}`, fetcher), {
      point: { latitude: 9.9312, longitude: 76.2673 },
      name: "Lumen",
    });
    assert.deepEqual(asked, [start]);
  });

  it("never lead anywhere but to a map", async () => {
    const { asked, fetcher } = walk({ [start]: "http://169.254.169.254/latest/meta-data" });
    assert.deepEqual(await resolveMapLink(start, fetcher), { point: null, name: null });
    assert.deepEqual(asked, [start]);
    assert.equal(await resolveMapLink("https://example.com/maps", fetcher), null);
    assert.equal(asked.length, 1);
  });

  it("don't go round in circles", async () => {
    const { asked, fetcher } = walk({ [start]: start });
    await resolveMapLink(start, fetcher);
    assert.ok(asked.length <= 5);
  });
});

it("says what isn't a map link", async () => {
  assert.equal((await call2("asha", "POST", "/places/read", { link: "hello" })).body.error, "not_a_map_link");
  assert.deepEqual((await call2("asha", "POST", "/places/read", { link: "9.9312, 76.2673" })).body.point, {
    latitude: 9.9312,
    longitude: 76.2673,
  });
});
