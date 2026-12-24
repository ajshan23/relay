import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

/*
 * After the first day, through the API on the local drill database: the ready-made automations filled in
 * for a business, switching one on, Relay's own unsubscribe page, and how far businesses got (admin).
 */
const DRILL = "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = process.env.ACCESS_TEST_DATABASE_URL ?? DRILL;
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");
const T = Date.now().toString(36);
process.env.PLATFORM_ADMIN_EMAILS = `owner.${T}@after.test`;

const { newId } = await import("@relay/core");
const { relayUnsubscribeToken } = await import("@relay/core/unsubscribe");
const { createDb, ensureBuiltInRoles, eq, schema } = await import("@relay/db");
const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const { auth } = await import("../src/modules/auth/auth");

const ctx = createContext();
const app = createApp(ctx);
const { db, sql } = createDb(process.env.DATABASE_URL);
const org = `org_af${T}`;
const branch = `br_af${T}`;
const number = `ch_af${T}`;
const agentId = `agt_af${T}`;
const PASSWORD = "After-first-day-1234";
const ids: string[] = [];
let owner = "";
let viewer = "";

async function signIn(role: "owner" | "member") {
  const email = `${role}.${T}@after.test`;
  const { user } = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name: role } });
  ids.push(user.id);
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
  return cookie;
}
type Item = {
  id: string;
  state: string;
  automationId: string | null;
  afterwards: string;
  preview: { text: string; options: string[] };
};
async function call(path: string, json?: unknown, cookie = owner) {
  const res = await app.request(`/api${path}${path.includes("?") ? "&" : "?"}branch=${branch}`, {
    method: json ? "POST" : "GET",
    headers: { cookie, ...(json ? { "content-type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Record<string, never> };
}
const ready = async (cookie = owner) => {
  const { items } = (await call("/automations/ready", undefined, cookie)).body as unknown as {
    items: Item[];
  };
  return Object.fromEntries(items.map((i) => [i.id, i])) as Record<string, Item>;
};
const services = (...names: string[]) =>
  db.insert(schema.learnRun).values({
    id: newId("learnRun"),
    organizationId: org,
    branchId: branch,
    agentId,
    kind: "website",
    status: "ready",
    items: [],
    facts: { sells: "service", services: names.map((name) => ({ name })), hours: [] } as never,
  });

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Lumen Dental", slug: org, createdAt: new Date() });
  await db.insert(schema.organizationPlan).values({ organizationId: org, plan: "growth" });
  await db
    .insert(schema.branch)
    .values({ id: branch, organizationId: org, name: "Main", slug: "main", timezone: "Asia/Dubai" });
  await ensureBuiltInRoles(db, org);
  await db.insert(schema.channelAccount).values({
    id: number,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_af${T}`,
    displayName: "Lumen",
    credentials: "test",
    status: "active",
    branchId: branch,
  });
  await db.insert(schema.aiAgent).values({
    id: agentId,
    organizationId: org,
    branchId: branch,
    handoff: { when: "", assignToUserId: null, message: "" },
  });
  owner = await signIn("owner");
  viewer = await signIn("member");
  const roles = await db.select().from(schema.role).where(eq(schema.role.organizationId, org));
  await db.insert(schema.memberGrant).values({
    id: newId("memberGrant"),
    organizationId: org,
    userId: ids[1] as string,
    roleId: roles.find((r) => r.builtIn === "viewer")?.id as string,
    allBranches: true,
    allNumbers: true,
  });
});
beforeEach(async () => {
  await db.delete(schema.automation).where(eq(schema.automation.organizationId, org));
  await db.delete(schema.learnRun).where(eq(schema.learnRun.organizationId, org));
  await db.delete(schema.bookingSetting).where(eq(schema.bookingSetting.organizationId, org));
  await db.delete(schema.messageTemplate).where(eq(schema.messageTemplate.organizationId, org));
  await db.delete(schema.startMilestone).where(eq(schema.startMilestone.organizationId, org));
  await db.update(schema.aiAgent).set({ status: "live" }).where(eq(schema.aiAgent.id, agentId));
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  for (const id of ids) await db.delete(schema.user).where(eq(schema.user.id, id));
  await sql.end();
  await ctx.redis.quit().catch(() => {});
  // The app's own connections would keep this process alive.
  setTimeout(() => process.exit(), 200).unref();
});

describe("ready-made automations", () => {
  it("are filled in with the business's name, services and live agent", async () => {
    await services("Teeth cleaning", "Invisalign", "Whitening");
    const r = await ready();
    assert.match(r.ad_lead?.preview.text ?? "", /^Hi Sara! Thanks for your message to Lumen Dental\./);
    assert.deepEqual(r.ad_lead?.preview.options, [
      "Teeth cleaning",
      "Invisalign",
      "Whitening",
      "Something else",
    ]);
    assert.match(r.ad_lead?.afterwards ?? "", /Mira answers/);
    assert.match(r.feedback?.preview.text ?? "", /How was your visit to Lumen Dental\?/);
    assert.equal(r.booking_reminders?.state, "bookings_off");
    await db.update(schema.aiAgent).set({ status: "paused" }).where(eq(schema.aiAgent.id, agentId));
    assert.match((await ready()).ad_lead?.afterwards ?? "", /your team/);
  });

  it("switch on with one tap: the draft made is the one previewed, and it publishes", async () => {
    await services("Teeth cleaning", "Invisalign", "Whitening");
    for (const starterId of ["ad_lead", "feedback"]) {
      const made = await call("/automations", { name: starterId, channelAccountId: number, starterId });
      assert.equal(made.status, 201);
      const { id } = (made.body as unknown as { automation: { id: string } }).automation;
      assert.equal((await ready())[starterId]?.state, "draft");
      const live = await call(`/automations/${id}/publish`, {
        acknowledgeWarnings: starterId === "feedback",
      });
      assert.equal(live.status, 200, JSON.stringify(live.body));
      assert.deepEqual(
        [(await ready())[starterId]?.state, (await ready())[starterId]?.automationId],
        ["on", id],
      );
    }
    const [row] = await db
      .select({ draft: schema.automation.draft })
      .from(schema.automation)
      .where(eq(schema.automation.starterId, "ad_lead"));
    assert.ok(JSON.stringify(row?.draft).includes(agentId));
  });

  it("aren't offered to people who can't switch them on, or without a number", async () => {
    assert.deepEqual(await ready(viewer), {});
    const CA = schema.channelAccount;
    await db.update(CA).set({ status: "disconnected" }).where(eq(CA.id, number));
    assert.deepEqual(await ready(), {});
    await db.update(CA).set({ status: "active" }).where(eq(CA.id, number));
  });

  it("say what booking reminders still need", async () => {
    const state = async () => (await ready()).booking_reminders?.state;
    const set = (v: object) =>
      db.update(schema.bookingSetting).set(v).where(eq(schema.bookingSetting.branchId, branch));
    await db.insert(schema.bookingSetting).values({
      branchId: branch,
      organizationId: org,
      enabled: true,
      hours: [],
      reminders: [{ hoursBefore: 24, enabled: true }],
    });
    assert.equal(await state(), "needs_template");
    assert.equal((await ready()).booking_reminders?.afterwards, "Sent a day before.");
    const templateId = `tpl_af${T}`;
    await db.insert(schema.messageTemplate).values({
      id: templateId,
      organizationId: org,
      name: "Booking reminder",
      slug: "booking_reminder",
      language: "en",
      purpose: "updates",
      content: {} as never,
    } as never);
    await db.insert(schema.templateChannel).values({
      id: newId("templateChannel"),
      organizationId: org,
      templateId,
      channelAccountId: number,
      scope: `waba_af${T}`,
      status: "in_review",
    } as never);
    assert.equal(await state(), "waiting");
    await db
      .update(schema.templateChannel)
      .set({ status: "ready" })
      .where(eq(schema.templateChannel.templateId, templateId));
    assert.equal(await state(), "choose_template");
    await set({ reminderTemplateId: templateId });
    assert.equal(await state(), "on");
    await set({ reminders: [{ hoursBefore: 24, enabled: false }] });
    assert.equal(await state(), "off");
  });

  it("are the next step on Today only after her first customer, until one is touched", async () => {
    const next = async (cookie = owner) =>
      (await call("/start", undefined, cookie)).body as unknown as { readyMade: boolean };
    assert.equal((await next()).readyMade, false);
    await db.insert(schema.startMilestone).values([
      { organizationId: org, step: "live" },
      { organizationId: org, step: "first_customer" },
    ]);
    assert.equal((await next()).readyMade, true);
    assert.equal((await next(viewer)).readyMade, false);
    await call("/automations", { name: "Ads", channelAccountId: number, starterId: "ad_lead" });
    assert.equal((await next()).readyMade, false);
  });
});

describe("Relay's own unsubscribe page", () => {
  const page = async (method: string, token: string, body?: string) => {
    const res = await app.request(`/u/${token}`, {
      method,
      body,
      headers: body ? { "content-type": "application/x-www-form-urlencoded" } : {},
    });
    return { status: res.status, html: await res.text() };
  };
  const out = async () =>
    (
      await db
        .select()
        .from(schema.emailOptOut)
        .where(eq(schema.emailOptOut.userId, ids[0] as string))
    ).length;

  it("changes nothing when opened, unsubscribes on the button or the mail app's own, and can be undone", async () => {
    const token = relayUnsubscribeToken(ctx.config.BETTER_AUTH_SECRET, ids[0] as string);
    const open = await page("GET", token);
    assert.equal(open.status, 200);
    assert.match(open.html, /sign-in codes/);
    assert.equal(await out(), 0);
    assert.match((await page("POST", token, "List-Unsubscribe=One-Click")).html, /You're unsubscribed/);
    assert.equal(await out(), 1);
    assert.equal((await page("POST", token)).status, 200, "twice is fine");
    assert.match((await page("POST", token, "again=1")).html, /back on the list/);
    assert.equal(await out(), 0);
    assert.equal((await page("GET", `${token}x`)).status, 404);
    assert.equal((await page("POST", relayUnsubscribeToken("other-secret", ids[0] as string))).status, 404);
  });
});

describe("how far businesses got", () => {
  it("is for Relay's own team, with each business's steps and emails", async () => {
    await db.insert(schema.startMilestone).values({ organizationId: org, step: "learned" });
    await db
      .insert(schema.firstDayEmail)
      .values({ organizationId: org, userId: ids[0] as string, kind: "reminder" });
    const got = await call("/admin/first-days");
    const all = (got.body as unknown as { businesses: { id: string; steps: object; emails: object }[] })
      .businesses;
    const mine = all.find((b) => b.id === org);
    assert.deepEqual(Object.keys(mine?.steps ?? {}), ["learned"]);
    assert.deepEqual(Object.keys(mine?.emails ?? {}), ["reminder"]);
    assert.equal((await call("/admin/first-days", undefined, viewer)).status, 404);
  });
});
