import assert from "node:assert/strict";
import { after, before, it } from "node:test";

/*
 * What a phone is told to mark who is in Relay already among its own contacts, on the local drill database: the
 * numbers and addresses of one branch, for people who may import there.
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.CHANNEL_SECRET_KEY ??= Buffer.alloc(32, 7).toString("base64");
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
const org = `org_ck${T}`;
const kochi = `br_ck1${T}`;
const calicut = `br_ck2${T}`;
const users: string[] = [];
const cookies: Record<string, string> = {};

async function person(name: string, roleId?: string) {
  const email = `${name}.${T}@known.test`;
  const password = "Known-test-1234";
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
      allBranches: false,
      branchIds: [kochi],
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

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Ck", slug: org, createdAt: new Date() });
  const roles = await ensureBuiltInRoles(db, org);
  await db.insert(schema.branch).values([
    { id: kochi, organizationId: org, name: "Kochi", slug: "kochi" },
    { id: calicut, organizationId: org, name: "Calicut", slug: "calicut" },
  ]);
  await person("owner");
  await person("agent", roles.agent.id);
  await person("viewer", roles.viewer.id);
  const ids = [newId("contact"), newId("contact"), newId("contact")] as const;
  await db.insert(schema.contact).values([
    { id: ids[0], organizationId: org, branchId: kochi, name: "Priya", phone: "919800000001" },
    { id: ids[1], organizationId: org, branchId: kochi, name: "Sam", email: "sam@example.test" },
    { id: ids[2], organizationId: org, branchId: calicut, name: "Omar", phone: "919800000007" },
  ]);
  // Wrote in from a number nobody typed into the contact.
  await db.insert(schema.contactIdentity).values({
    id: newId("contactIdentity"),
    organizationId: org,
    contactId: ids[1],
    branchId: kochi,
    channelType: "whatsapp",
    scope: "test",
    externalId: `x${T}`,
    phone: "971501234567",
  });
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of users) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

const known = async (who: string, branch: string) => {
  const res = await app.request(`/api/contacts/known?branch=${branch}`, {
    headers: { cookie: cookies[who] as string },
  });
  return { status: res.status, body: (await res.json()) as { phones: string[]; emails: string[] } };
};

it("gives one branch's numbers and addresses, those they wrote from too", async () => {
  const { status, body } = await known("agent", kochi);
  assert.equal(status, 200);
  assert.deepEqual(body.phones.sort(), ["919800000001", "971501234567"]);
  assert.deepEqual(body.emails, ["sam@example.test"]);
  assert.deepEqual((await known("owner", calicut)).body, { phones: ["919800000007"], emails: [] });
});

it("isn't for who can't import, nor for another branch", async () => {
  assert.equal((await known("viewer", kochi)).status, 403);
  assert.equal((await known("agent", calicut)).status, 403);
});
