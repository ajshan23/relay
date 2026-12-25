import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * "Refresh status" on a template, on the local drill database and an in-process fake Meta (never real
 * data or Meta): the copy takes the status Meta has now, except when Meta still has the version from
 * before the last change.
 * Run: npx tsx --env-file=../../.env --test test/templates-refresh.test.ts
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const TEXT = "Hi {{first_name}}, your order is ready.";
let answer: { status?: number; body: Record<string, unknown> } = { body: {} };
const seen: string[] = [];
const meta = createServer((req, res) => {
  seen.push(`${req.method} ${req.url}`);
  res.setHeader("content-type", "application/json");
  res.statusCode = answer.status ?? 200;
  res.end(JSON.stringify(answer.body));
});
await new Promise<void>((r) => meta.listen(0, "127.0.0.1", r));
process.env.META_GRAPH_URL = `http://127.0.0.1:${(meta.address() as AddressInfo).port}`;

const { encryptSecret, env, newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, schema, sql: raw } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_tr${T}`;
const branch = `br_tr${T}`;
const numbers = [`ch_tr1${T}`, `ch_tr2${T}`];
const template = newId("template");
const draft = newId("template");
const externalId = `77${Date.now()}`;
const PASSWORD = "Refresh-test-1234";
let userId = "";
let cookie = "";

const refresh = async (id = template) => {
  const res = await app.request(`/api/templates/${id}/refresh`, { method: "POST", headers: { cookie } });
  return {
    status: res.status,
    body: (await res.json()) as {
      earlier?: boolean;
      error?: string;
      message?: string;
      template?: { channels: { status: string; reason: string | null }[] };
    },
  };
};
const atMeta = (status: string, text = TEXT, more: Record<string, unknown> = {}) => {
  answer = { body: { id: externalId, status, components: [{ type: "BODY", text }], ...more } };
};
type Status = "in_review" | "ready" | "needs_changes";
const inRelay = (status: Status, error: string | null = null) =>
  db
    .update(schema.templateChannel)
    // now() keeps microseconds, as rows made by the database itself do.
    .set({ status, error, reason: error, updatedAt: raw`now()` as unknown as Date })
    .where(eq(schema.templateChannel.templateId, template));
const copies = () =>
  db.select().from(schema.templateChannel).where(eq(schema.templateChannel.templateId, template));

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Refresh test", slug: `refresh-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "growth" });
  await db
    .insert(schema.branch)
    .values({ id: branch, organizationId: org, name: "Marina", slug: `m-${T}`, timezone: "Asia/Dubai" });
  const credentials = encryptSecret({ accessToken: "test-token" }, env().CHANNEL_SECRET_KEY ?? "");
  await db.insert(schema.channelAccount).values(
    numbers.map((id) => ({
      id,
      organizationId: org,
      type: "whatsapp" as const,
      provider: "meta" as const,
      externalId: `pn${id}`,
      displayName: "Front desk",
      credentials,
      providerMeta: { wabaId: `waba${T}` },
      status: "active" as const,
      branchId: branch,
    })),
  );
  await ensureBuiltInRoles(db, org);
  const content = { header: null, body: TEXT, footer: null, buttons: [] };
  await db.insert(schema.messageTemplate).values(
    [template, draft].map((id, i) => ({
      id,
      organizationId: org,
      name: "Order ready",
      slug: `order_ready_${i}`,
      purpose: "updates",
      content,
      variables: [{ name: "first_name", example: "Sara" }],
    })),
  );
  // Two numbers of one business account share Meta's template.
  await db.insert(schema.templateChannel).values(
    numbers.map((channelAccountId) => ({
      id: newId("templateChannel"),
      organizationId: org,
      templateId: template,
      channelAccountId,
      scope: `waba:waba${T}`,
      externalId,
      status: "in_review" as const,
    })),
  );
  const email = `owner.${T}@refresh.test`;
  const r = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: "Owner" } });
  userId = r.user.id;
  await db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, userId));
  await db
    .insert(schema.member)
    .values({ id: newId("member"), organizationId: org, userId, role: "owner", createdAt: new Date() });
  const res = await auth.api.signInEmail({ body: { email, password: PASSWORD }, returnHeaders: true });
  cookie = (res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie") ?? ""])
    .map((c) => c.split(";")[0])
    .join("; ");
  await auth.api.setActiveOrganization({ body: { organizationId: org }, headers: new Headers({ cookie }) });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  if (userId) await db.delete(schema.user).where(eq(schema.user.id, userId));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  meta.close();
  process.exit(0);
});

beforeEach(() => {
  seen.length = 0;
});

describe("refresh a template's status", () => {
  it("an approval whose webhook never came turns every number ready, asking Meta once", async () => {
    await inRelay("in_review");
    atMeta("APPROVED");
    const r = await refresh();
    assert.equal(r.status, 200);
    assert.equal(r.body.earlier, false);
    assert.deepEqual(
      r.body.template?.channels.map((c) => c.status),
      ["ready", "ready"],
    );
    assert.equal(seen.length, 1);
    assert.match(seen[0] ?? "", new RegExp(`^GET /v[\\d.]+/${externalId}\\?`));
    assert.ok((await copies()).every((c) => c.decidedAt));
  });

  it("an approved template Meta paused or rejected shows it, with the reason", async () => {
    await inRelay("ready");
    atMeta("PAUSED");
    assert.equal((await refresh()).body.template?.channels[0]?.status, "paused");
    atMeta("REJECTED", TEXT, { rejected_reason: "INVALID_FORMAT" });
    const rejected = (await refresh()).body.template?.channels[0];
    assert.equal(rejected?.status, "needs_changes");
    assert.match(rejected?.reason ?? "", /message format/);
  });

  it("clears a false error once Meta has this text", async () => {
    await inRelay("needs_changes", "WhatsApp is still reviewing the last version.");
    atMeta("PENDING");
    const r = (await refresh()).body.template?.channels[0];
    assert.deepEqual([r?.status, r?.reason], ["in_review", null]);
    assert.equal((await copies())[0]?.error, null);
  });

  it("never turns a change ready while Meta still has the approved earlier version", async () => {
    atMeta("APPROVED", "Hi {{first_name}}, the old text.");
    await inRelay("needs_changes", "Refused");
    let r = await refresh();
    assert.equal(r.body.earlier, true);
    assert.equal(r.body.template?.channels[0]?.status, "needs_changes");
    await inRelay("in_review");
    r = await refresh();
    assert.equal(r.body.earlier, true);
    assert.equal(r.body.template?.channels[0]?.status, "in_review");
  });

  it("takes the category Meta approved it under, even while a change here waits", async () => {
    const purpose = async (to?: string) => {
      const row = eq(schema.messageTemplate.id, template);
      if (to) await db.update(schema.messageTemplate).set({ purpose: to }).where(row);
      return (await db.select().from(schema.messageTemplate).where(row))[0]?.purpose;
    };
    await inRelay("in_review");
    atMeta("APPROVED", TEXT, { category: "MARKETING" });
    const r = await refresh();
    assert.equal((r.body.template as { purpose?: string } | undefined)?.purpose, "marketing");

    // The state the old error left behind: refused here, approved as marketing at Meta.
    await purpose("updates");
    await inRelay("needs_changes", "WhatsApp doesn't let an approved template change its purpose.");
    atMeta("APPROVED", "Hi {{first_name}}, the old text.", { category: "MARKETING" });
    assert.equal((await refresh()).body.earlier, true);
    assert.equal(await purpose(), "marketing");

    // A page opened before that still says utility when it saves: the channel's category stays.
    await inRelay("ready");
    const save = (to: string) =>
      app.request(`/api/templates/${template}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({
          name: "Order ready",
          language: "en",
          purpose: to,
          content: { header: null, body: TEXT, footer: null, buttons: [] },
          variables: [{ name: "first_name", example: "Sara" }],
        }),
      });
    assert.equal((await save("updates")).status, 200);
    assert.equal(await purpose(), "marketing");
    await inRelay("ready");
    assert.equal((await save("login")).status, 409);
    // Refused by Meta: another purpose may be just what it needs.
    await inRelay("needs_changes");
    assert.equal((await save("updates")).status, 200);
    assert.equal(await purpose(), "updates");
  });

  it("says so when the channel can't answer, or the template was never sent", async () => {
    await inRelay("ready");
    answer = { status: 400, body: { error: { message: "Object does not exist", code: 100 } } };
    const r = await refresh();
    assert.equal(r.status, 422);
    assert.match(r.body.message ?? "", /does not exist/);
    assert.equal((await copies())[0]?.status, "ready");
    assert.equal((await refresh(draft)).status, 409);
    assert.equal((await refresh("tpl_nope")).status, 404);
  });
});
