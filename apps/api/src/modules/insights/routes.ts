import { and, desc, eq, schema, sql } from "@relay/db";
import { type Context, Hono } from "hono";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, can, fail, requireOrg } from "../branches/access";
import { type BranchEnv, requireBranch } from "../contacts/shared";
import { visibleTo } from "../conversations/access";
import { chatState } from "../conversations/state";
import {
  addDays,
  aiAgentReport,
  busiestHours,
  campaignsReport,
  daily,
  dayCount,
  localToday,
  previousScope,
  replyTimesByDay,
  type Scope,
  teammates,
  totals,
} from "./queries";

/*
 * Today (what needs a person now, what the AI agent is handling, what got done) and Insights (how the
 * branch did over a period, against the period before). One branch at a time, in its own timezone.
 *
 *   GET /api/today?branch=                        live lists for the home screen
 *   GET /api/today/digest?branch=&period=          yesterday | week, against the one before
 *   GET /api/insights/overview?branch=&from=&to=   totals, by day, busiest hours
 *   GET /api/insights/conversations?…              by day, reply times, backlog, teammates
 *   GET /api/insights/ai-agent?…&agent=            the AI agent's work
 *   GET /api/insights/campaigns?…                  broadcasts, opt-outs, automations
 *   GET /api/insights/branches?from=&to=           key numbers for every branch they can see
 */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;

async function timezoneOf(ctx: AppContext, branchId: string) {
  const [b] = await ctx.db
    .select({ tz: schema.branch.timezone })
    .from(schema.branch)
    .where(eq(schema.branch.id, branchId))
    .limit(1);
  return b?.tz || "UTC";
}

/** The period asked for (?from=&to=, local dates), else the last 7 days up to today. */
function periodOf(q: (k: string) => string | undefined, tz: string): { from: string; to: string } | string {
  const today = localToday(tz);
  const to = q("to") ?? today;
  const from = q("from") ?? addDays(to, -6);
  if (!DATE.test(from) || !DATE.test(to)) return "Dates look like 2026-11-28.";
  if (from > to) return "The start date is after the end date.";
  if (dayCount({ from, to }) > MAX_DAYS) return "Pick a period of a year or less.";
  return { from, to: to > today ? today : to };
}

const iso = (v: unknown) =>
  v === null || v === undefined
    ? null
    : v instanceof Date
      ? v.toISOString()
      : new Date(`${String(v).replace(" ", "T").replace(/Z?$/, "Z")}`).toISOString();

type Env = AccessEnv & BranchEnv;

/** Mounted at /api/insights and /api/today (see app.ts). */
export function insightsRoutes(ctx: AppContext) {
  const app = new Hono<Env>();
  const today = new Hono<Env>();
  app.use(requireSession, requireOrg(ctx));
  today.use(requireSession, requireOrg(ctx));

  const reportsOk = (c: { var: AccessEnv["Variables"] & BranchEnv["Variables"] }) =>
    can(c.var.access, "reports.view", { branchId: c.var.branchId });

  /** The branch, its timezone and the period, or the reason it can't be read. */
  async function scopeOf(c: Context<Env>) {
    const tz = await timezoneOf(ctx, c.var.branchId);
    const period = periodOf((k) => c.req.query(k), tz);
    if (typeof period === "string") return { error: fail(c, 422, "invalid_period", period) };
    const scope: Scope = { orgId: c.var.access.orgId, branchId: c.var.branchId, tz, ...period };
    return { scope };
  }

  // ---------------------------------------------------------------- Insights

  app.get("/overview", requireBranch(ctx), async (c) => {
    if (!reportsOk(c)) return fail(c, 403, "forbidden", "You don't have access to Insights.");
    const r = await scopeOf(c);
    if ("error" in r) return r.error;
    const { scope } = r;
    const [now, before, byDay, hours] = await Promise.all([
      totals(ctx, scope),
      totals(ctx, previousScope(scope)),
      daily(ctx, scope),
      busiestHours(ctx, scope),
    ]);
    return c.json({
      period: { from: scope.from, to: scope.to, timezone: scope.tz },
      totals: now,
      previous: before,
      daily: byDay,
      hours,
    });
  });

  app.get("/conversations", requireBranch(ctx), async (c) => {
    if (!reportsOk(c)) return fail(c, 403, "forbidden", "You don't have access to Insights.");
    const r = await scopeOf(c);
    if ("error" in r) return r.error;
    const { scope } = r;
    const cv = schema.conversation;
    const [now, before, byDay, replies, people, [backlog]] = await Promise.all([
      totals(ctx, scope),
      totals(ctx, previousScope(scope)),
      daily(ctx, scope),
      replyTimesByDay(ctx, scope),
      teammates(ctx, scope),
      ctx.db
        .select({
          open: sql<number>`count(*) filter (where ${cv.status} = 'open')::int`,
          needsYou: sql<number>`count(*) filter (where ${chatState.aiState} = 'needs_you')::int`,
          unassigned: sql<number>`count(*) filter (where ${cv.status} = 'open' and ${cv.assignedUserId} is null and ${cv.kind} = 'direct')::int`,
          withAi: sql<number>`count(*) filter (where ${cv.status} = 'open' and ${cv.aiAgentId} is not null)::int`,
        })
        .from(cv)
        .where(and(eq(cv.organizationId, scope.orgId), eq(cv.branchId, scope.branchId))),
    ]);
    return c.json({
      period: { from: scope.from, to: scope.to, timezone: scope.tz },
      totals: now,
      previous: before,
      daily: byDay,
      replyTimes: replies,
      teammates: people,
      backlog,
    });
  });

  app.get("/ai-agent", requireBranch(ctx), async (c) => {
    if (!reportsOk(c)) return fail(c, 403, "forbidden", "You don't have access to Insights.");
    const r = await scopeOf(c);
    if ("error" in r) return r.error;
    const agents = await ctx.db
      .select({ id: schema.aiAgent.id, name: schema.aiAgent.name, status: schema.aiAgent.status })
      .from(schema.aiAgent)
      .where(
        and(eq(schema.aiAgent.organizationId, r.scope.orgId), eq(schema.aiAgent.branchId, r.scope.branchId)),
      )
      .orderBy(schema.aiAgent.createdAt);
    const agentId = c.req.query("agent");
    const scope: Scope = {
      ...r.scope,
      agentId: agentId && agents.some((a) => a.id === agentId) ? agentId : null,
    };
    const [now, before] = await Promise.all([
      aiAgentReport(ctx, scope),
      aiAgentReport(ctx, previousScope(scope)),
    ]);
    return c.json({
      period: { from: scope.from, to: scope.to, timezone: scope.tz },
      agents,
      agentId: scope.agentId,
      report: now,
      previous: before,
    });
  });

  app.get("/campaigns", requireBranch(ctx), async (c) => {
    if (!reportsOk(c)) return fail(c, 403, "forbidden", "You don't have access to Insights.");
    const r = await scopeOf(c);
    if ("error" in r) return r.error;
    const [now, before] = await Promise.all([
      campaignsReport(ctx, r.scope),
      campaignsReport(ctx, previousScope(r.scope)),
    ]);
    return c.json({
      period: { from: r.scope.from, to: r.scope.to, timezone: r.scope.tz },
      ...now,
      previous: before.totals,
    });
  });

  // Every branch they may see Insights for, side by side (each in its own timezone).
  app.get("/branches", async (c) => {
    const access = c.var.access;
    const branches = (
      await ctx.db
        .select({ id: schema.branch.id, name: schema.branch.name, tz: schema.branch.timezone })
        .from(schema.branch)
        .where(and(eq(schema.branch.organizationId, access.orgId), sql`${schema.branch.archivedAt} is null`))
        .orderBy(schema.branch.name)
    ).filter((b) => can(access, "reports.view", { branchId: b.id }));
    if (!branches.length) return fail(c, 403, "forbidden", "You don't have access to Insights.");
    const rows = await Promise.all(
      branches.map(async (b) => {
        const tz = b.tz || "UTC";
        const period = periodOf((k) => c.req.query(k), tz);
        if (typeof period === "string") return null;
        const scope: Scope = { orgId: access.orgId, branchId: b.id, tz, ...period };
        return { id: b.id, name: b.name, period, totals: await totals(ctx, scope) };
      }),
    );
    if (rows.some((x) => !x)) return fail(c, 422, "invalid_period", "Check the dates.");
    return c.json({ branches: rows });
  });

  // ---------------------------------------------------------------- Today

  today.get("/", requireBranch(ctx), async (c) => {
    const access = c.var.access;
    const branchId = c.var.branchId;
    const tz = await timezoneOf(ctx, branchId);
    const today = localToday(tz);
    const scope: Scope = { orgId: access.orgId, branchId, tz, from: today, to: today };
    const cv = schema.conversation;
    const seen = visibleTo(access, branchId);
    const dayStart = sql`((${today}::date)::timestamp at time zone ${tz}) at time zone 'UTC'`;
    const title = sql<string>`coalesce(${schema.contact.name}, ${schema.contactIdentity.profileName}, ${schema.contactIdentity.phone}, ${schema.contactIdentity.username}, 'WhatsApp user')`;
    const rowsQuery = () =>
      ctx.db
        .select({
          id: cv.id,
          title,
          channelType: schema.channelAccount.type,
          channelName: schema.channelAccount.displayName,
          preview: cv.lastMessagePreview,
          assigneeId: cv.assignedUserId,
          assigneeName: schema.user.name,
          assigneeImage: schema.user.image,
          agentName: schema.aiAgent.name,
          state: chatState.aiState,
          lastAt: chatState.lastRealAt,
          handoffAt: chatState.handoffAt,
          handoffReason: chatState.handoffReason,
          closedAt: cv.closedAt,
          status: cv.status,
        })
        .from(cv)
        .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, cv.channelAccountId))
        .leftJoin(schema.contact, eq(schema.contact.id, cv.contactId))
        .leftJoin(schema.contactIdentity, eq(schema.contactIdentity.id, cv.contactIdentityId))
        .leftJoin(schema.user, eq(schema.user.id, cv.assignedUserId))
        .leftJoin(schema.aiAgent, eq(schema.aiAgent.id, cv.aiAgentId));

    const [waiting, handling, handled, bookings, broadcasts, [mentions], miraToday] = await Promise.all([
      rowsQuery()
        .where(and(seen, sql`${chatState.aiState} = 'needs_you'`))
        .orderBy(sql`coalesce(${chatState.handoffAt}, ${chatState.lastRealAt}) asc nulls last`)
        .limit(100),
      rowsQuery()
        .where(and(seen, sql`${cv.status} = 'open' and ${cv.aiAgentId} is not null`))
        .orderBy(desc(cv.lastMessageAt))
        .limit(100),
      rowsQuery()
        .where(
          and(
            seen,
            sql`((${chatState.aiState} = 'done' and ${chatState.lastRealAt} >= ${dayStart})
              or (${cv.status} = 'closed' and ${cv.closedAt} >= ${dayStart}))`,
          ),
        )
        .orderBy(desc(sql`coalesce(${cv.closedAt}, ${chatState.lastRealAt})`))
        .limit(100),
      ctx.db
        .select({
          id: schema.booking.id,
          title: schema.booking.title,
          startsAt: schema.booking.startsAt,
          endsAt: schema.booking.endsAt,
          status: schema.booking.status,
          bookedBy: schema.booking.bookedBy,
          contactName: sql<string | null>`coalesce(${schema.contact.name}, ${schema.contact.phone})`,
          conversationId: schema.booking.conversationId,
        })
        .from(schema.booking)
        .leftJoin(schema.contact, eq(schema.contact.id, schema.booking.contactId))
        .where(
          and(
            eq(schema.booking.organizationId, access.orgId),
            eq(schema.booking.branchId, branchId),
            sql`(${schema.booking.startsAt} at time zone ${tz})::date = ${today}::date`,
          ),
        )
        .orderBy(schema.booking.startsAt)
        .limit(100),
      ctx.db
        .select({
          id: schema.broadcast.id,
          name: schema.broadcast.name,
          status: schema.broadcast.status,
          total: schema.broadcast.total,
          sent: schema.broadcast.sent,
          read: schema.broadcast.read,
          replied: schema.broadcast.replied,
          schedule: schema.broadcast.schedule,
          startedAt: schema.broadcast.startedAt,
        })
        .from(schema.broadcast)
        .where(
          and(
            eq(schema.broadcast.organizationId, access.orgId),
            eq(schema.broadcast.branchId, branchId),
            sql`(${schema.broadcast.status} in ('sending', 'preparing', 'paused', 'scheduled')
              or ${schema.broadcast.startedAt} >= ${dayStart})`,
          ),
        )
        .orderBy(desc(schema.broadcast.createdAt))
        .limit(10),
      ctx.db
        .select({ n: sql<number>`count(distinct ${schema.mention.conversationId})::int` })
        .from(schema.mention)
        .innerJoin(cv, eq(cv.id, schema.mention.conversationId))
        .where(
          and(
            eq(schema.mention.userId, access.userId),
            sql`${schema.mention.readAt} is null`,
            eq(cv.branchId, branchId),
          ),
        ),
      aiAgentReport(ctx, scope),
    ]);
    const canSeeBroadcasts = can(access, "broadcasts.view", { branchId });
    const out = (r: (typeof waiting)[number]) => ({
      id: r.id,
      title: r.title,
      channelType: r.channelType,
      channelName: r.channelName,
      preview: r.preview,
      assignee: r.assigneeId ? { id: r.assigneeId, name: r.assigneeName, image: r.assigneeImage } : null,
      agentName: r.agentName,
      state: r.state,
      status: r.status,
      lastAt: iso(r.lastAt),
      waitingSince: iso(r.handoffAt ?? r.lastAt),
      handoffReason: r.handoffReason,
      closedAt: iso(r.closedAt),
    });
    return c.json({
      today,
      timezone: tz,
      counts: {
        waiting: waiting.length,
        handling: handling.length,
        handled: handled.length,
        mentions: mentions?.n ?? 0,
        bookings: bookings.filter((b) => b.status !== "cancelled").length,
      },
      waiting: waiting.map(out),
      handling: handling.map(out),
      handled: handled.map(out),
      bookings,
      broadcasts: canSeeBroadcasts ? broadcasts.map((b) => ({ ...b, startedAt: iso(b.startedAt) })) : [],
      mira: {
        chats: miraToday.chats,
        replies: miraToday.replies,
        handedOver: miraToday.handedOver,
        aiOnly: miraToday.aiOnly,
        questions: miraToday.gaps.open,
        bookings: miraToday.bookings,
      },
      canSeeReports: can(access, "reports.view", { branchId }),
    });
  });

  // Look back: yesterday or this week so far, against the one before (same length).
  today.get("/digest", requireBranch(ctx), async (c) => {
    if (!reportsOk(c)) return fail(c, 403, "forbidden", "Ask a manager for access to Insights to see this.");
    const tz = await timezoneOf(ctx, c.var.branchId);
    const today = localToday(tz);
    const period = c.req.query("period") === "week" ? "week" : "yesterday";
    let from: string;
    let to: string;
    if (period === "yesterday") {
      from = addDays(today, -1);
      to = from;
    } else {
      // Monday of this week up to today.
      const dow = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
      from = addDays(today, 1 - dow);
      to = today;
    }
    const scope: Scope = { orgId: c.var.access.orgId, branchId: c.var.branchId, tz, from, to };
    const prev = previousScope(scope);
    const [now, before, ai, campaigns] = await Promise.all([
      totals(ctx, scope),
      totals(ctx, prev),
      aiAgentReport(ctx, scope),
      campaignsReport(ctx, scope),
    ]);
    return c.json({
      period: { kind: period, from, to, timezone: tz },
      previousPeriod: { from: prev.from, to: prev.to },
      totals: now,
      previous: before,
      reasons: ai.reasons.slice(0, 5),
      questions: ai.questions.slice(0, 5),
      broadcasts: campaigns.totals,
    });
  });

  return { insights: app, today };
}
