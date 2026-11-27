import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { aiCredits, createDb, eq, schema, settleCreditOverage } from "@relay/db";
import { Hono } from "hono";
import type { AppContext } from "../src/context";
import { requireFeature, roomProblem, usageOf } from "../src/lib/plan";

/*
 * Plans on a throwaway database (the local drill DB, never Relay's real data): limits refuse at the
 * boundary and pass below it, a disconnected number doesn't count, features follow the plan, and AI
 * credits add bought top-ups and settle a month's overage once.
 */
const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql } = createDb(URL);
const ctx = { db } as unknown as AppContext;

const T = Date.now().toString(36);
const org = `org_p${T}`;
const branch = `br_p${T}`;

async function setPlan(
  plan: "starter" | "growth" | "trial",
  extra: Partial<typeof schema.organizationPlan.$inferInsert> = {},
) {
  const values = { plan, trialEndsAt: null, paidUntil: null, extras: {}, overrides: {}, ...extra };
  await db
    .insert(schema.organizationPlan)
    .values({ organizationId: org, ...values })
    .onConflictDoUpdate({ target: schema.organizationPlan.organizationId, set: values });
}

async function addNumber(id: string, status: "active" | "disconnected" = "active") {
  await db.insert(schema.channelAccount).values({
    id,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: id,
    displayName: id,
    credentials: "x",
    branchId: branch,
    status,
  });
}

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: org, name: "Plan test", slug: `plan-t${T}`, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
});

after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await sql.end();
});

describe("limits", () => {
  it("counts branches and numbers, leaving out disconnected numbers", async () => {
    await addNumber(`ch1_${T}`);
    await addNumber(`ch2_${T}`, "disconnected");
    const u = await usageOf(ctx, org);
    assert.equal(u.branches, 1);
    assert.equal(u.numbers, 1);
  });

  it("refuses a second number on Starter, with the add-on and the next plan", async () => {
    await setPlan("starter");
    const problem = await roomProblem(ctx, org, "numbers");
    assert.match(
      problem ?? "",
      /Starter plan includes 1 WhatsApp number\. Add a number \(\$29 a month\) or move to Growth\./,
    );
  });

  it("allows it once a number add-on is bought, or on Growth", async () => {
    await setPlan("starter", { extras: { numbers: 1 } });
    assert.equal(await roomProblem(ctx, org, "numbers"), null);
    await setPlan("growth");
    assert.equal(await roomProblem(ctx, org, "numbers"), null);
    assert.equal(await roomProblem(ctx, org, "numbers", 2), null, "3 numbers fit Growth");
    assert.match((await roomProblem(ctx, org, "numbers", 3)) ?? "", /Growth plan includes 3/);
  });

  it("checks a broadcast's reach against the month's recipients", async () => {
    await setPlan("starter");
    assert.equal(await roomProblem(ctx, org, "broadcastRecipients", 10_000), null);
    assert.match(
      (await roomProblem(ctx, org, "broadcastRecipients", 10_001)) ?? "",
      /10,000 broadcast recipients a month/,
    );
  });

  it("refuses anything new once the trial has ended", async () => {
    await setPlan("trial", { trialEndsAt: new Date(Date.now() - 60_000) });
    assert.match((await roomProblem(ctx, org, "branches")) ?? "", /free trial has ended/);
  });
});

describe("features", () => {
  const app = new Hono();
  app.get("/:feature", async (c) => {
    const denied = await requireFeature(c, ctx, org, c.req.param("feature") as "callRecording");
    return denied ?? c.json({ ok: true });
  });

  it("refuses call recording on Starter and allows it on Growth", async () => {
    await setPlan("starter");
    const no = await app.request("/callRecording");
    assert.equal(no.status, 403);
    const body = (await no.json()) as { error: string; message: string };
    assert.equal(body.error, "plan_feature");
    assert.match(body.message, /available from the Growth plan\. You're on Starter\./);
    await setPlan("growth");
    assert.equal((await app.request("/callRecording")).status, 200);
    assert.equal((await app.request("/customRoles")).status, 403, "custom roles start on Pro");
  });
});

describe("AI credits", () => {
  const lastMonth = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 1, 15));

  async function use(credits: number, at = new Date()) {
    await db.insert(schema.aiUsage).values({
      id: `use_${T}_${Math.random().toString(36).slice(2)}`,
      organizationId: org,
      stepKey: `s_${Math.random()}`,
      kind: "reply",
      model: "test",
      credits,
      createdAt: at,
    });
  }

  it("gives the plan's allowance plus bought credits", async () => {
    await setPlan("starter");
    await use(100);
    let c = await aiCredits(db, org, 0);
    assert.deepEqual(c, { used: 100, allowance: 2_500, left: 2_400, bought: 0 });
    await db.insert(schema.aiCreditLedger).values({
      id: `cl_t_${T}`,
      organizationId: org,
      delta: 1_000,
      kind: "topup",
      createdAt: lastMonth,
    });
    c = await aiCredits(db, org, 0);
    assert.equal(c.left, 3_400);
    assert.equal(c.bought, 1_000);
  });

  it("settles last month's use beyond the allowance from bought credits, once", async () => {
    await use(2_800, lastMonth); // 300 over Starter's 2,500
    await settleCreditOverage(db);
    await settleCreditOverage(db);
    const rows = await db
      .select()
      .from(schema.aiCreditLedger)
      .where(eq(schema.aiCreditLedger.organizationId, org));
    const overage = rows.filter((r) => r.kind === "overage");
    assert.equal(overage.length, 1);
    assert.equal(overage[0]?.delta, -300);
    assert.equal((await aiCredits(db, org, 0)).bought, 700);
  });

  it("stops the allowance when the plan has ended (bought credits stay)", async () => {
    await setPlan("trial", { trialEndsAt: new Date(Date.now() - 60_000) });
    const c = await aiCredits(db, org, 0);
    assert.equal(c.allowance, 0);
    assert.equal(c.left, 600, "700 bought minus 100 used this month");
  });
});
