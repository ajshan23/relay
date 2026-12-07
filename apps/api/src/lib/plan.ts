import {
  addOnPrices,
  type EffectivePlan,
  featureNames,
  isUnlimited,
  limitNames,
  type PlanFeatures,
  type PlanLimits,
  planWith,
  planWithRoom,
} from "@relay/core/plans";
import { and, count, eq, gte, isNull, monthStart, ne, planOf, schema, sum } from "@relay/db";
import type { Context } from "hono";
import type { AppContext } from "../context";
import { fail } from "../modules/branches/access";

/*
 * Plan limits and features in the API: before something new is added (a number, a branch, a member,
 * an agent, a live automation, a broadcast) or a feature is switched on, the business's plan is
 * checked. A refusal says what the plan includes and how to get more, in words the web shows as is.
 */

type Countable = Exclude<keyof PlanLimits, "aiCredits" | "storageGB">;

/** What the business uses now, for each limit that is counted (not AI credits or storage). */
export async function usageOf(ctx: AppContext, orgId: string): Promise<Record<Countable, number>> {
  const one = async (q: Promise<{ n: number | string | null }[]>) => Number((await q)[0]?.n ?? 0);
  const [branches, numbers, members, invites, aiAgents, liveAutomations, broadcastRecipients] =
    await Promise.all([
      one(
        ctx.db
          .select({ n: count() })
          .from(schema.branch)
          .where(and(eq(schema.branch.organizationId, orgId), isNull(schema.branch.archivedAt))),
      ),
      one(
        ctx.db
          .select({ n: count() })
          .from(schema.channelAccount)
          .where(
            and(
              eq(schema.channelAccount.organizationId, orgId),
              ne(schema.channelAccount.status, "disconnected"),
              // Plans count WhatsApp numbers; email inboxes aren't priced yet.
              eq(schema.channelAccount.type, "whatsapp"),
            ),
          ),
      ),
      one(ctx.db.select({ n: count() }).from(schema.member).where(eq(schema.member.organizationId, orgId))),
      one(
        ctx.db
          .select({ n: count() })
          .from(schema.invitation)
          .where(and(eq(schema.invitation.organizationId, orgId), eq(schema.invitation.status, "pending"))),
      ),
      one(ctx.db.select({ n: count() }).from(schema.aiAgent).where(eq(schema.aiAgent.organizationId, orgId))),
      one(
        ctx.db
          .select({ n: count() })
          .from(schema.automation)
          .where(and(eq(schema.automation.organizationId, orgId), eq(schema.automation.status, "live"))),
      ),
      one(
        ctx.db
          .select({ n: sum(schema.broadcast.total) })
          .from(schema.broadcast)
          .where(
            and(eq(schema.broadcast.organizationId, orgId), gte(schema.broadcast.startedAt, monthStart())),
          ),
      ),
    ]);
  return { branches, numbers, members: members + invites, aiAgents, liveAutomations, broadcastRecipients };
}

const usd = (n: number) => `$${n}`;

/** "Your Growth plan includes 3 WhatsApp numbers. Add one ($29 a month) or move to Pro." */
function limitMessage(plan: EffectivePlan, limit: Countable, need: number) {
  const n = plan.limits[limit];
  const words = limitNames[limit];
  const have = `${n.toLocaleString("en-US")} ${n === 1 ? words.one : words.many}`;
  if (plan.status === "expired")
    return `Your ${plan.name === "Free trial" ? "free trial has" : `${plan.name} plan has`} ended. Choose a plan to add more.`;
  const next = planWithRoom(limit, need);
  const addOn =
    limit === "numbers"
      ? ` Add a number (${usd(addOnPrices.number.usd)} a month) or move to ${next.name}.`
      : limit === "members"
        ? ` Add a team member (${usd(addOnPrices.member.usd)} a month) or move to ${next.name}.`
        : limit === "branches"
          ? ` Add a branch (${usd(addOnPrices.branch.usd)} a month) or move to ${next.name}.`
          : ` Move to ${next.name} for more.`;
  return `Your ${plan.name === "Free trial" ? "free trial includes" : `${plan.name} plan includes`} ${have}.${next.key === plan.key ? " Talk to us for more." : addOn}`;
}

/** Null when there's room for `adding` more of `limit`, else what the plan includes (to tell the user). */
export async function roomProblem(
  ctx: AppContext,
  orgId: string,
  limit: Countable,
  adding = 1,
): Promise<string | null> {
  const plan = await planOf(ctx.db, orgId);
  if (plan.status !== "expired" && isUnlimited(plan.limits[limit])) return null;
  const used = (await usageOf(ctx, orgId))[limit];
  if (plan.status !== "expired" && used + adding <= plan.limits[limit]) return null;
  return limitMessage(plan, limit, used + adding);
}

/**
 * Null when there's room for `adding` more of `limit`, else the 403 to send. An expired plan has no
 * room for anything new (what exists keeps working).
 */
export async function requireRoom(
  c: Context,
  ctx: AppContext,
  orgId: string,
  limit: Countable,
  adding = 1,
): Promise<Response | null> {
  const problem = await roomProblem(ctx, orgId, limit, adding);
  return problem ? fail(c, 403, "plan_limit", problem) : null;
}

/** Null when the plan includes the feature, else the 403 to send. */
export async function requireFeature(
  c: Context,
  ctx: AppContext,
  orgId: string,
  feature: keyof PlanFeatures,
): Promise<Response | null> {
  const plan = await planOf(ctx.db, orgId);
  if (plan.features[feature] && plan.status !== "expired") return null;
  const name = featureNames[feature];
  return fail(
    c,
    403,
    "plan_feature",
    plan.status === "expired"
      ? `${name} needs an active plan. Your ${plan.name === "Free trial" ? "free trial" : "plan"} has ended.`
      : `${name} ${name.endsWith("s") ? "are" : "is"} available from the ${planWith(feature).name} plan. You're on ${plan.name}.`,
  );
}
