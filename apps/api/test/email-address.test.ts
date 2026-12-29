import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/*
 * An email inbox on Relay's own domain keeps saving its name and signature, while no inbox can newly
 * claim that domain. On the local drill database (never real data or Amazon).
 * Run: npx tsx --env-file=../../.env --test test/email-address.test.ts
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
process.env.WEB_URL = "https://app.ourdomain.test";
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
const org = `org_ea${T}`;
const branch = `br_ea${T}`;
const inbox = `ch_ea${T}`;
let cookie = "";
let userId = "";

async function patch(body: unknown) {
  const res = await app.request(`/api/channels/email/${inbox}`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as { error?: string } };
}
const meta = async () => {
  const [row] = await db
    .select({ meta: schema.channelAccount.providerMeta })
    .from(schema.channelAccount)
    .where(eq(schema.channelAccount.id, inbox));
  return row?.meta as Record<string, unknown>;
};

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Email test", slug: `email-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "pro" });
  await db
    .insert(schema.branch)
    .values({ id: branch, organizationId: org, name: "Main", slug: `ea-${T}`, timezone: "Asia/Dubai" });
  await ensureBuiltInRoles(db, org);
  const login = { email: `owner.${T}@email-address.test`, password: "Address-test-1234" };
  const { user } = await auth.api.signUpEmail({ body: { ...login, name: "Owner" } });
  userId = user.id;
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, userId));
  await db.insert(schema.member).values({
    id: newId("member"),
    organizationId: org,
    userId,
    role: "owner",
    createdAt: new Date(),
  });
  const res = await auth.api.signInEmail({ body: login, returnHeaders: true });
  cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
  await db.insert(schema.channelAccount).values({
    id: inbox,
    organizationId: org,
    branchId: branch,
    type: "email",
    provider: "ses",
    externalId: `test-${T}@in.ourdomain.test`,
    displayName: "Support",
    status: "active",
    credentials: "",
    providerMeta: {
      inboundAddress: `test-${T}@in.ourdomain.test`,
      fromName: "Support",
      fromAddress: "support@ourdomain.test",
      domainStatus: "verified",
      signature: null,
    },
  });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  if (userId) await db.delete(schema.user).where(eq(schema.user.id, userId));
  await sql.end();
  setTimeout(() => process.exit(), 200).unref();
});

describe("an inbox on Relay's own domain", () => {
  it("saves its name and signature with the address unchanged", async () => {
    const res = await patch({ fromName: "Help", fromAddress: "Support@ourdomain.test", signature: "Thanks" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const m = await meta();
    assert.deepEqual(
      [m.fromName, m.signature, m.fromAddress, m.domainStatus],
      ["Help", "Thanks", "support@ourdomain.test", "verified"],
    );
  });

  it("keeps what the AI agent does with its emails, and refuses anything else", async () => {
    const setting = async () => {
      const [row] = await db
        .select({ settings: schema.channelAccount.settings })
        .from(schema.channelAccount)
        .where(eq(schema.channelAccount.id, inbox));
      return row?.settings;
    };
    assert.equal((await patch({ emailAgent: "draft" })).status, 200);
    assert.deepEqual(await setting(), { emailAgent: "draft" });
    assert.equal((await patch({ fromName: "Help desk" })).status, 200);
    assert.deepEqual(await setting(), { emailAgent: "draft" }, "saving the name leaves it");
    assert.notEqual((await patch({ emailAgent: "everything" })).status, 200);
  });

  it("can't move to another address on that domain", async () => {
    const res = await patch({ fromAddress: "sales@ourdomain.test" });
    assert.equal(res.status, 422);
    assert.equal(res.json.error, "invalid_from");
    assert.equal((await meta()).fromAddress, "support@ourdomain.test");
  });
});
