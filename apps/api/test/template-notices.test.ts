import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * What people are told when WhatsApp moves a template to another type, on the local drill database (never
 * real data or Meta).
 * Run: npx tsx --env-file=../../.env --test test/template-notices.test.ts
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { newId } = await import("@relay/core");
const { createDb, ensureBuiltInRoles, eq, ilike, inArray, schema, sql: raw } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const T = Date.now().toString(36);
const org = `org_tm${T}`;
const [marina, jbr] = [`br_tm1${T}`, `br_tm2${T}`];
const [marinaNumber, jbrNumber] = [`ch_tm1${T}`, `ch_tm2${T}`];
const [onMarina, onJbr, draft] = [newId("template"), newId("template"), newId("template")];
const externalId = `66${Date.now()}`;
const PASSWORD = "Notices-test-1234";
const DAY = 24 * 60 * 60_000;
const users: string[] = [];
type Who = "owner" | "manager" | "viewer";
const cookies = {} as Record<Who, string>;

type Notice = { kind: string; from: string; to: string; at: string | null; seen: boolean };
type Body = {
  notices: { id: string; name: string; notice: Notice }[];
  seen: number;
  template: { purpose: string; purposeNotice: Notice | null };
  templates: { id: string; notice: Notice | null }[];
  moved: { id: string; notice: Notice }[];
};
async function call(who: Who, method: string, path: string, body?: unknown) {
  const res = await app.request(`/api${path}`, {
    method,
    headers: { cookie: cookies[who], "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ...((await res.json()) as Body), status: res.status };
}
const notices = async (who: Who) =>
  (await call(who, "GET", "/templates/notices")).notices?.map((n) => n.id).sort() ?? [];
const seen = (who: Who, ids: string[]) => call(who, "POST", "/templates/notices/seen", { ids });
const set = (id: string, v: Partial<typeof schema.messageTemplate.$inferInsert>) =>
  db.update(schema.messageTemplate).set(v).where(eq(schema.messageTemplate.id, id));
const moved = { purpose: "marketing", purposeFrom: "updates", purposeChangedAt: new Date() };
const plain = {
  purpose: "updates",
  purposeFrom: null,
  purposeChangedAt: null,
  purposeNext: null,
  purposeNextAt: null,
  purposeSeenAt: null,
};

async function person(who: Who) {
  const email = `${who}.${T}@notices.test`;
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
    .values({ id: org, name: "Notices test", slug: `notices-${T}`, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "pro" });
  await db.insert(schema.branch).values(
    [marina, jbr].map((id, i) => ({
      id,
      organizationId: org,
      name: `Branch ${i + 1}`,
      slug: `tm${i}-${T}`,
      timezone: "Asia/Dubai",
    })),
  );
  await db.insert(schema.channelAccount).values(
    [marinaNumber, jbrNumber].map((id, i) => ({
      id,
      organizationId: org,
      type: "whatsapp" as const,
      provider: "meta" as const,
      externalId: `pn${id}`,
      displayName: `Number ${i + 1}`,
      credentials: "test",
      status: "active" as const,
      branchId: i ? jbr : marina,
      providerMeta: { wabaId: `waba${T}` },
    })),
  );
  await db.insert(schema.messageTemplate).values(
    [onMarina, onJbr, draft].map((id, i) => ({
      id,
      organizationId: org,
      name: `Trial ending ${i + 1}`,
      slug: `trial_ending_${i + 1}`,
      purpose: "updates",
      content: { header: null, body: "Your trial ends soon.", footer: null, buttons: [] },
    })),
  );
  await db.insert(schema.templateChannel).values(
    [onMarina, onJbr].map((templateId, i) => ({
      id: newId("templateChannel"),
      organizationId: org,
      templateId,
      channelAccountId: i ? jbrNumber : marinaNumber,
      scope: `waba:waba${T}`,
      externalId: `${externalId}${i}`,
      status: "ready" as const,
    })),
  );
  const roles = await ensureBuiltInRoles(db, org);
  await person("owner");
  for (const who of ["manager", "viewer"] as const)
    await db.insert(schema.memberGrant).values({
      id: newId("memberGrant"),
      organizationId: org,
      userId: await person(who),
      roleId: roles[who].id,
      allBranches: false,
      branchIds: [marina],
      allNumbers: true,
      numberIds: [],
    });
});

beforeEach(async () => {
  for (const id of [onMarina, onJbr, draft]) await set(id, plain);
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await db.delete(schema.user).where(inArray(schema.user.id, users));
  await db.delete(schema.webhookEvent).where(ilike(schema.webhookEvent.dedupeKey, `tm${T}-%`));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  process.exit(0);
});

describe("news that WhatsApp moved a template", () => {
  it("goes to the people who manage that template, and to nobody else", async () => {
    assert.deepEqual(await notices("owner"), []);
    await set(onMarina, moved);
    await set(onJbr, moved);
    assert.deepEqual(await notices("owner"), [onMarina, onJbr].sort());
    assert.deepEqual(await notices("manager"), [onMarina]);
    assert.deepEqual(await notices("viewer"), []);
  });

  it("stays until somebody who manages it says they've read it; the template keeps the story", async () => {
    await set(onMarina, moved);
    await set(onJbr, moved);
    assert.equal((await seen("viewer", [onMarina])).seen, 0);
    // The manager can't mark another branch's template as read.
    assert.equal((await seen("manager", [onMarina, onJbr])).seen, 1);
    assert.deepEqual(await notices("owner"), [onJbr]);
    const { template } = await call("owner", "GET", `/templates/${onMarina}`);
    const n = template.purposeNotice;
    assert.deepEqual([n?.kind, n?.from, n?.to, n?.seen], ["moved", "updates", "marketing", true]);
  });

  it("is over once somebody chooses another type themselves", async () => {
    await set(onMarina, moved);
    await db
      .update(schema.templateChannel)
      .set({ status: "needs_changes", externalId: null })
      .where(eq(schema.templateChannel.templateId, onMarina));
    const body = {
      name: "Trial ending 1",
      language: "en",
      content: { header: null, body: "Your plan is active.", footer: null, buttons: [] },
      variables: [],
    };
    const keep = await call("owner", "PATCH", `/templates/${onMarina}`, { ...body, purpose: "marketing" });
    assert.equal(keep.template.purposeNotice?.kind, "moved");
    const change = await call("owner", "PATCH", `/templates/${onMarina}`, { ...body, purpose: "updates" });
    assert.deepEqual([change.template.purpose, change.template.purposeNotice], ["updates", null]);
    await db
      .update(schema.templateChannel)
      .set({ status: "ready", externalId: `${externalId}0` })
      .where(eq(schema.templateChannel.templateId, onMarina));
  });

  it("shows on a broadcast that isn't finished, when the move came after it was made", async () => {
    const id = newId("broadcast");
    const at = `?branch=${marina}`;
    await db.insert(schema.broadcast).values({
      id,
      organizationId: org,
      branchId: marina,
      channelType: "whatsapp",
      channelAccountId: marinaNumber,
      name: "Trial week",
      content: { kind: "template", templateId: onMarina, values: {} } as never,
      audience: {} as never,
      schedule: {} as never,
      status: "scheduled",
      createdAt: new Date(Date.now() - DAY),
    });
    const told = async () =>
      (await call("owner", "GET", `/broadcasts/${id}${at}`)).moved.map((m) => m.notice.kind);
    assert.deepEqual(await told(), []);
    await set(onMarina, { purposeNext: "marketing", purposeNextAt: new Date(Date.now() + DAY) });
    assert.deepEqual(await told(), ["planned"]);
    await set(onMarina, { ...plain, ...moved });
    assert.deepEqual(await told(), ["moved"]);
    // Moved before the broadcast was made: whoever made it saw the type then.
    await set(onMarina, { purposeChangedAt: new Date(Date.now() - 2 * DAY) });
    assert.deepEqual(await told(), []);
    await set(onMarina, moved);
    await db.update(schema.broadcast).set({ status: "completed" }).where(eq(schema.broadcast.id, id));
    assert.deepEqual(await told(), []);
    const options = await call("owner", "GET", `/broadcasts/options${at}`);
    assert.equal(options.templates.find((t) => t.id === onMarina)?.notice?.kind, "moved");
  });
});

describe("templates moved before Relay kept track", () => {
  it("are filled in from WhatsApp's stored messages", async () => {
    const file = new URL("../../../packages/db/migrations/0056_template_moved.sql", import.meta.url);
    const fill = readFileSync(file, "utf8").split("--> statement-breakpoint").pop() ?? "";
    assert.match(fill, /UPDATE "message_template" t/);
    const message = (n: number, id: string, value: Record<string, unknown>, receivedAt: Date) => ({
      id: newId("webhookEvent"),
      provider: "meta" as const,
      object: "whatsapp_business_account",
      dedupeKey: `tm${T}-${n}`,
      receivedAt,
      payload: {
        entry: [
          {
            changes: [
              { field: "template_category_update", value: { message_template_id: Number(id), ...value } },
            ],
          },
        ],
      },
    });
    const was = { previous_category: "UTILITY", new_category: "MARKETING" };
    const at = new Date(Date.now() - 3 * DAY);
    await db.insert(schema.webhookEvent).values([
      message(1, `${externalId}0`, was, at),
      // Only the notice a day ahead: nothing moved.
      message(2, `${externalId}1`, { new_category: "UTILITY", correct_category: "MARKETING" }, at),
      // Payloads of another shape must not stop the update.
      { ...message(3, "1", was, at), payload: { entry: { odd: true } } },
      { ...message(4, "1", was, at), payload: { entry: [{ changes: "odd" }, "odd"] } },
    ]);
    await set(onMarina, { purpose: "marketing" });
    await db.execute(raw.raw(fill));
    const rows = await db
      .select()
      .from(schema.messageTemplate)
      .where(inArray(schema.messageTemplate.id, [onMarina, onJbr]));
    const one = rows.find((r) => r.id === onMarina);
    assert.deepEqual([one?.purposeFrom, one?.purposeChangedAt?.getTime()], ["updates", at.getTime()]);
    assert.equal(rows.find((r) => r.id === onJbr)?.purposeFrom, null);
  });
});
