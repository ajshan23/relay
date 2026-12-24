import { newId, type SystemHealth, systemHealthKey } from "@relay/core";
import { firstDaysSince } from "@relay/core/first-day";
import { type PlanKey, planKeys } from "@relay/core/plans";
import {
  aiCredits,
  asc,
  creditBalance,
  eq,
  getStorageUsage,
  gte,
  planOf,
  schema,
  syncStorageLimit,
} from "@relay/db";
import { Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { usageOf } from "../../lib/plan";
import { type AuthEnv, requireSession } from "../auth/session";
import { fail } from "../branches/access";
import { parseBody } from "../branches/routes";

/*
 * Relay's own admin: the people in PLATFORM_ADMIN_EMAILS see every business, set its plan and "paid
 * until" (payments come later), add-ons and special limits, and add AI credits.
 */

export function isPlatformAdmin(ctx: AppContext, email: string | null | undefined): boolean {
  if (!email) return false;
  const list = (ctx.config.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.toLowerCase());
}

const count = z.number().int().min(0).max(10_000);
const planBody = z.object({
  plan: z.enum(planKeys as unknown as [PlanKey, ...PlanKey[]]),
  billingPeriod: z.enum(["m", "q", "y"]).optional(),
  currency: z.enum(["usd", "aed", "eur", "gbp"]).optional(),
  trialEndsAt: z.iso.datetime({ offset: true }).nullable().optional(),
  paidUntil: z.iso.datetime({ offset: true }).nullable().optional(),
  extras: z
    .object({ members: count, numbers: count, branches: count, storageGB: count })
    .partial()
    .optional(),
  overrides: z.record(z.string(), z.union([z.number().int().min(0), z.boolean()])).optional(),
  note: z.string().trim().max(500).nullable().optional(),
});

export function adminRoutes(ctx: AppContext) {
  const app = new Hono<AuthEnv>();
  app.use(requireSession);
  app.use(async (c, next) => {
    if (!isPlatformAdmin(ctx, c.var.user.email)) return fail(c, 404, "not_found");
    await next();
  });

  /** How Relay is doing, as the worker last measured it. Null when it hasn't for a minute (it's down). */
  app.get("/system", async (c) => {
    const raw = await ctx.redis.get(systemHealthKey).catch(() => null);
    return c.json({ system: raw ? (JSON.parse(raw) as SystemHealth) : null });
  });

  /** Every business with its plan, status and what it uses. */
  app.get("/orgs", async (c) => {
    const orgs = await ctx.db
      .select({
        id: schema.organization.id,
        name: schema.organization.name,
        createdAt: schema.organization.createdAt,
        row: schema.organizationPlan,
      })
      .from(schema.organization)
      .leftJoin(schema.organizationPlan, eq(schema.organizationPlan.organizationId, schema.organization.id))
      .orderBy(asc(schema.organization.createdAt));
    const out = [];
    for (const o of orgs) {
      const [plan, usage, credits, storage] = await Promise.all([
        planOf(ctx.db, o.id),
        usageOf(ctx, o.id),
        aiCredits(ctx.db, o.id, 0),
        getStorageUsage(ctx.db, o.id),
      ]);
      out.push({
        id: o.id,
        name: o.name,
        createdAt: o.createdAt,
        plan,
        stored: o.row
          ? {
              plan: o.row.plan,
              billingPeriod: o.row.billingPeriod,
              currency: o.row.currency,
              trialEndsAt: o.row.trialEndsAt,
              paidUntil: o.row.paidUntil,
              extras: o.row.extras,
              overrides: o.row.overrides,
              note: o.row.note,
              updatedAt: o.row.updatedAt,
            }
          : null,
        usage: {
          ...usage,
          aiCreditsUsed: credits.used,
          aiCreditsBought: credits.bought,
          storageBytes: storage.usedBytes,
        },
      });
    }
    return c.json({ orgs: out });
  });

  /** How far each business that joined since steps are noted got with setting up, and the emails it had. */
  app.get("/first-days", async (c) => {
    const O = schema.organization;
    const since = new Date(`${firstDaysSince}T00:00:00Z`);
    const [orgs, steps, emails] = await Promise.all([
      ctx.db
        .select({ id: O.id, name: O.name, joinedAt: O.createdAt })
        .from(O)
        .where(gte(O.createdAt, since))
        .orderBy(asc(O.createdAt)),
      ctx.db.select().from(schema.startMilestone).where(gte(schema.startMilestone.at, since)),
      ctx.db.select().from(schema.firstDayEmail),
    ]);
    const byOrg = <T extends { organizationId: string }>(rows: T[]) => {
      const m = new Map<string, T[]>();
      for (const r of rows) m.set(r.organizationId, [...(m.get(r.organizationId) ?? []), r]);
      return m;
    };
    const stepsOf = byOrg(steps);
    const emailsOf = byOrg(emails);
    return c.json({
      since: firstDaysSince,
      businesses: orgs.map((o) => ({
        ...o,
        steps: Object.fromEntries((stepsOf.get(o.id) ?? []).map((s) => [s.step, s.at])),
        emails: Object.fromEntries((emailsOf.get(o.id) ?? []).map((e) => [e.kind, e.at])),
      })),
    });
  });

  /** Sets a business's plan (and keeps its storage limit in step). */
  app.patch("/orgs/:id/plan", async (c) => {
    const parsed = await parseBody(c, planBody);
    if ("error" in parsed) return parsed.error;
    const orgId = c.req.param("id");
    const [org] = await ctx.db
      .select({ id: schema.organization.id })
      .from(schema.organization)
      .where(eq(schema.organization.id, orgId));
    if (!org) return fail(c, 404, "not_found");
    const b = parsed.data;
    const values = {
      plan: b.plan,
      ...(b.billingPeriod ? { billingPeriod: b.billingPeriod } : {}),
      ...(b.currency ? { currency: b.currency } : {}),
      ...(b.trialEndsAt !== undefined ? { trialEndsAt: b.trialEndsAt ? new Date(b.trialEndsAt) : null } : {}),
      ...(b.paidUntil !== undefined ? { paidUntil: b.paidUntil ? new Date(b.paidUntil) : null } : {}),
      ...(b.extras ? { extras: b.extras } : {}),
      ...(b.overrides ? { overrides: b.overrides } : {}),
      ...(b.note !== undefined ? { note: b.note } : {}),
      updatedByUserId: c.var.user.id,
      updatedAt: new Date(),
    };
    await ctx.db
      .insert(schema.organizationPlan)
      .values({ organizationId: orgId, ...values })
      .onConflictDoUpdate({ target: schema.organizationPlan.organizationId, set: values });
    const plan = await planOf(ctx.db, orgId);
    await syncStorageLimit(ctx.db, orgId, plan);
    return c.json({ plan });
  });

  /** Adds AI credits that never expire (a top-up the business bought, or a goodwill gift). */
  app.post("/orgs/:id/credits", async (c) => {
    const parsed = await parseBody(
      c,
      z.object({
        credits: z.number().int().min(1).max(10_000_000),
        note: z.string().trim().max(200).optional(),
      }),
    );
    if ("error" in parsed) return parsed.error;
    const orgId = c.req.param("id");
    await ctx.db.insert(schema.aiCreditLedger).values({
      id: newId("aiCreditLedger"),
      organizationId: orgId,
      delta: parsed.data.credits,
      kind: "topup",
      note: parsed.data.note ?? `Added by ${c.var.user.email}`,
    });
    return c.json({ bought: await creditBalance(ctx.db, orgId) });
  });

  return app;
}
