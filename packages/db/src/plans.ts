import { type EffectivePlan, effectivePlan, type PlanRow } from "@relay/core/plans";
import { and, eq, gte, lt, sum } from "drizzle-orm";
import type { Db } from "./client";
import { aiCreditAllowance, aiCreditLedger, aiUsage } from "./schema/agents";
import { organizationPlan, storageUsage } from "./schema/settings";

/*
 * A business's plan as stored (organization_plan) and as it applies now, its AI credit balance, and
 * the monthly settle that takes each month's use beyond the allowance from bought credits.
 */

export async function planRowOf(db: Db, orgId: string): Promise<PlanRow | null> {
  const [row] = await db
    .select()
    .from(organizationPlan)
    .where(eq(organizationPlan.organizationId, orgId))
    .limit(1);
  return row
    ? {
        plan: row.plan,
        trialEndsAt: row.trialEndsAt,
        paidUntil: row.paidUntil,
        extras: row.extras,
        overrides: row.overrides,
      }
    : null;
}

/** The plan as it applies now (limits with add-ons, features, trial or expired). */
export async function planOf(db: Db, orgId: string, now = new Date()): Promise<EffectivePlan> {
  return effectivePlan(await planRowOf(db, orgId), now);
}

/** Keeps the storage limit in step with the plan (reserveStorage enforces it). */
export async function syncStorageLimit(db: Db, orgId: string, plan: EffectivePlan) {
  const limitBytes = plan.limits.storageGB * 1024 * 1024 * 1024;
  await db
    .insert(storageUsage)
    .values({ organizationId: orgId, usedBytes: 0, limitBytes })
    .onConflictDoUpdate({ target: storageUsage.organizationId, set: { limitBytes, updatedAt: new Date() } });
}

/** The first moment of the current month, in UTC (allowances reset monthly). */
export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Bought credits left (top-ups minus what earlier months used beyond their allowance). */
export async function creditBalance(db: Db, orgId: string): Promise<number> {
  const [row] = await db
    .select({ n: sum(aiCreditLedger.delta) })
    .from(aiCreditLedger)
    .where(eq(aiCreditLedger.organizationId, orgId));
  return Number(row?.n ?? 0);
}

/**
 * Credits used this month, the month's allowance and what's left. The allowance is the business's own
 * override when set, else its plan's (0 once the plan expired; businesses without a plan row get
 * `defaultMonthly`). Bought credits come on top and never expire.
 */
export async function aiCredits(
  db: Db,
  orgId: string,
  defaultMonthly: number,
  now = new Date(),
): Promise<{ used: number; allowance: number; left: number; bought: number }> {
  const [used] = await db
    .select({ n: sum(aiUsage.credits) })
    .from(aiUsage)
    .where(and(eq(aiUsage.organizationId, orgId), gte(aiUsage.createdAt, monthStart(now))));
  const [override] = await db
    .select({ n: aiCreditAllowance.monthlyCredits })
    .from(aiCreditAllowance)
    .where(eq(aiCreditAllowance.organizationId, orgId));
  const row = await planRowOf(db, orgId);
  const plan = effectivePlan(row, now);
  const allowance =
    plan.status === "expired" ? 0 : (override?.n ?? (row ? plan.limits.aiCredits : defaultMonthly));
  const bought = Math.max(0, await creditBalance(db, orgId));
  const usedN = Number(used?.n ?? 0);
  return { used: usedN, allowance, left: Math.max(0, allowance + bought - usedN), bought };
}

/**
 * Settles last month for every business with bought credits: what it used beyond its allowance comes
 * off its balance, once (the ledger row is unique per month). Safe to run every hour.
 */
export async function settleCreditOverage(db: Db, now = new Date()): Promise<{ settled: number }> {
  const thisMonth = monthStart(now);
  const lastMonth = new Date(Date.UTC(thisMonth.getUTCFullYear(), thisMonth.getUTCMonth() - 1, 1));
  const key = `${lastMonth.getUTCFullYear()}-${String(lastMonth.getUTCMonth() + 1).padStart(2, "0")}`;
  const orgs = await db
    .selectDistinct({ id: aiCreditLedger.organizationId })
    .from(aiCreditLedger)
    .where(eq(aiCreditLedger.kind, "topup"));
  let settled = 0;
  for (const { id } of orgs) {
    const [done] = await db
      .select({ id: aiCreditLedger.id })
      .from(aiCreditLedger)
      .where(
        and(
          eq(aiCreditLedger.organizationId, id),
          eq(aiCreditLedger.kind, "overage"),
          eq(aiCreditLedger.month, key),
        ),
      )
      .limit(1);
    if (done) continue;
    const [used] = await db
      .select({ n: sum(aiUsage.credits) })
      .from(aiUsage)
      .where(
        and(
          eq(aiUsage.organizationId, id),
          gte(aiUsage.createdAt, lastMonth),
          lt(aiUsage.createdAt, thisMonth),
        ),
      );
    const [override] = await db
      .select({ n: aiCreditAllowance.monthlyCredits })
      .from(aiCreditAllowance)
      .where(eq(aiCreditAllowance.organizationId, id));
    const plan = await planOf(db, id, lastMonth);
    const allowance = override?.n ?? plan.limits.aiCredits;
    // Only credits bought before this month can cover last month's use.
    const [held] = await db
      .select({ n: sum(aiCreditLedger.delta) })
      .from(aiCreditLedger)
      .where(and(eq(aiCreditLedger.organizationId, id), lt(aiCreditLedger.createdAt, thisMonth)));
    const balance = Number(held?.n ?? 0);
    const over = Math.min(Math.max(0, Number(used?.n ?? 0) - allowance), Math.max(0, balance));
    await db
      .insert(aiCreditLedger)
      .values({
        id: `cl_${id}_${key}`,
        organizationId: id,
        delta: -over,
        kind: "overage",
        month: key,
        note: over ? `Used ${over} credits beyond ${key}'s allowance` : null,
      })
      .onConflictDoNothing();
    settled++;
  }
  return { settled };
}
