import { automationWorkflows } from "@relay/core/automations";
import { localTime, nextDate, zonedTime } from "@relay/core/bookings";
import { type SQL, schema, sql } from "@relay/db";
import type { AppContext } from "../../context";
import { chatState } from "../conversations/state";

/*
 * The numbers behind Today and Insights, as plain SQL over a business's messages, chats, bookings,
 * broadcasts and calls. Everything is for one branch and a period of whole local days in the branch's
 * timezone (the database keeps UTC). Imported phone-app history, notes and reactions never count.
 */

export type Scope = {
  orgId: string;
  branchId: string;
  tz: string;
  /** First local day, YYYY-MM-DD. */
  from: string;
  /** Last local day (included), YYYY-MM-DD. */
  to: string;
  /** Only this AI agent's work (AI agent report). */
  agentId?: string | null;
};

/** The period just before, as long as this one. */
export function previousScope(s: Scope): Scope {
  const days = dayCount(s);
  return { ...s, from: addDays(s.from, -days), to: addDays(s.from, -1) };
}

export function addDays(date: string, n: number): string {
  const [y = 0, m = 1, d = 1] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function dayCount(s: Pick<Scope, "from" | "to">): number {
  return Math.round((Date.parse(`${s.to}T00:00:00Z`) - Date.parse(`${s.from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Today's date where the branch is. */
export const localToday = (tz: string, now = new Date()) => localTime(now, tz).date;

/** UTC instants of the period's start and end (end excluded). */
function bounds(s: Scope) {
  return { start: zonedTime(s.from, 0, s.tz), end: zonedTime(nextDate(s.to), 0, s.tz) };
}

/** A UTC instant as the database's zone-less UTC timestamp. */
const ts = (d: Date) => sql`(${d.toISOString()}::timestamptz at time zone 'UTC')`;
/** A zone-less UTC column as the branch's local date. */
const localDay = (col: SQL, tz: string) => sql`((${col} at time zone 'UTC') at time zone ${tz})::date`;

const rowsOf = <T>(res: unknown): T[] =>
  (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as T[];
const n = (v: unknown) => Number(v ?? 0);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Messages that count: in this branch's chats and the period, no notes, reactions, history or failed sends. */
function messageScope(s: Scope, alias = "m") {
  const { start, end } = bounds(s);
  return sql`${sql.raw(alias)}.organization_id = ${s.orgId}
    and ${sql.raw(alias)}.sent_at >= ${ts(start)} and ${sql.raw(alias)}.sent_at < ${ts(end)}
    and ${sql.raw(alias)}.type <> 'reaction'
    and coalesce(${sql.raw(alias)}.content ->> 'via', '') <> 'phone_app_history'
    and not (${sql.raw(alias)}.direction = 'outbound' and ${sql.raw(alias)}.status = 'failed')
    and exists (select 1 from ${schema.conversation} c where c.id = ${sql.raw(alias)}.conversation_id and c.branch_id = ${s.branchId})`;
}

const agentOnly = (s: Scope, alias = "m") =>
  s.agentId ? sql`and ${sql.raw(alias)}.content ->> 'aiAgentId' = ${s.agentId}` : sql``;

// ------------------------------------------------------------------ totals

export type Totals = {
  conversations: number;
  messagesIn: number;
  messagesOut: number;
  /** Chats the AI agent replied in. */
  aiChats: number;
  /** Chats a teammate replied in. */
  teamChats: number;
  /** Chats the AI agent answered with no teammate and no hand-over. */
  aiOnly: number;
  handoffs: number;
  newContacts: number;
  bookings: number;
  aiBookings: number;
  closed: number;
  replyMedianSec: number | null;
  replyP90Sec: number | null;
  /** Customer messages still waiting for an answer at the end of the period. */
  unanswered: number;
};

export async function totals(ctx: AppContext, s: Scope): Promise<Totals> {
  const { start, end } = bounds(s);
  const handoff = chatState.isHandoffNote("m");
  const [chats, contacts, bookings, closed, reply] = await Promise.all([
    ctx.db.execute(sql`
      with per as (
        select m.conversation_id,
          bool_or(m.direction = 'inbound') as asked,
          bool_or(m.direction = 'outbound' and m.sender_type = 'ai_agent' and m.type <> 'note') as ai,
          bool_or(m.direction = 'outbound' and m.sender_type = 'user' and m.type <> 'note') as team,
          bool_or(${handoff}) as handed,
          count(*) filter (where ${handoff}) as handoffs,
          count(*) filter (where m.direction = 'inbound') as n_in,
          count(*) filter (where m.direction = 'outbound' and m.type <> 'note') as n_out
        from ${schema.message} m
        where ${messageScope(s)}
        group by 1
      )
      select count(*) filter (where asked) as conversations,
        coalesce(sum(n_in), 0) as messages_in, coalesce(sum(n_out), 0) as messages_out,
        count(*) filter (where ai) as ai_chats, count(*) filter (where team) as team_chats,
        count(*) filter (where ai and not team and not handed) as ai_only,
        coalesce(sum(handoffs), 0) as handoffs
      from per`),
    ctx.db.execute(sql`
      select count(*) as n from ${schema.contact}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId}
        and created_at >= ${ts(start)} and created_at < ${ts(end)}`),
    ctx.db.execute(sql`
      select count(*) as n, count(*) filter (where booked_by = 'ai') as ai from ${schema.booking}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId}
        and created_at >= ${start.toISOString()}::timestamptz and created_at < ${end.toISOString()}::timestamptz`),
    ctx.db.execute(sql`
      select count(*) as n from ${schema.conversation}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId}
        and closed_at >= ${ts(start)} and closed_at < ${ts(end)}`),
    replyTimes(ctx, s),
  ]);
  const c = rowsOf<Record<string, unknown>>(chats)[0] ?? {};
  const b = rowsOf<Record<string, unknown>>(bookings)[0] ?? {};
  return {
    conversations: n(c.conversations),
    messagesIn: n(c.messages_in),
    messagesOut: n(c.messages_out),
    aiChats: n(c.ai_chats),
    teamChats: n(c.team_chats),
    aiOnly: n(c.ai_only),
    handoffs: n(c.handoffs),
    newContacts: n(rowsOf<{ n: unknown }>(contacts)[0]?.n),
    bookings: n(b.n),
    aiBookings: n(b.ai),
    closed: n(rowsOf<{ n: unknown }>(closed)[0]?.n),
    replyMedianSec: reply.medianSec,
    replyP90Sec: reply.p90Sec,
    unanswered: reply.unanswered,
  };
}

// ------------------------------------------------------------------ reply time

/**
 * Customer turns in the period (an inbound message after one of ours, or a chat's first) and how long
 * until the next reply from a teammate, the AI agent or an automation.
 */
function turnsSql(s: Scope) {
  const { start, end } = bounds(s);
  // Look a day back so a turn that began just before the period is known not to start inside it.
  const lookback = { ...s, from: addDays(s.from, -1) };
  return sql`
    with seq as (
      select m.id, m.conversation_id, m.direction, m.sent_at,
        lag(m.direction) over (partition by m.conversation_id order by m.sent_at, m.id) as prev_dir
      from ${schema.message} m
      where ${messageScope(lookback)} and m.type not in ('note', 'call')
        and (m.direction = 'inbound' or m.sender_type in ('user', 'ai_agent', 'bot'))
    ), turns as (
      select s.conversation_id, s.sent_at as asked_at
      from seq s
      where s.direction = 'inbound' and s.prev_dir is distinct from 'inbound'
        and s.sent_at >= ${ts(start)} and s.sent_at < ${ts(end)}
    )
    select t.asked_at, r.sent_at as replied_at, r.sender_type, r.sender_user_id,
      extract(epoch from (r.sent_at - t.asked_at)) as wait_sec
    from turns t
    left join lateral (
      select x.sent_at, x.sender_type, x.sender_user_id from ${schema.message} x
      where x.conversation_id = t.conversation_id and x.direction = 'outbound' and x.sent_at > t.asked_at
        and x.type not in ('note', 'reaction') and x.sender_type in ('user', 'ai_agent', 'bot')
        and not (x.status = 'failed')
      order by x.sent_at limit 1
    ) r on true`;
}

export async function replyTimes(
  ctx: AppContext,
  s: Scope,
): Promise<{ medianSec: number | null; p90Sec: number | null; unanswered: number }> {
  const res = await ctx.db.execute(sql`
    select percentile_cont(0.5) within group (order by wait_sec) filter (where wait_sec is not null) as median,
      percentile_cont(0.9) within group (order by wait_sec) filter (where wait_sec is not null) as p90,
      count(*) filter (where wait_sec is null) as unanswered
    from (${turnsSql(s)}) w`);
  const r = rowsOf<Record<string, unknown>>(res)[0] ?? {};
  return { medianSec: num(r.median), p90Sec: num(r.p90), unanswered: n(r.unanswered) };
}

export async function replyTimesByDay(ctx: AppContext, s: Scope) {
  const res = await ctx.db.execute(sql`
    select ${localDay(sql`asked_at`, s.tz)}::text as day,
      percentile_cont(0.5) within group (order by wait_sec) filter (where wait_sec is not null) as median,
      percentile_cont(0.9) within group (order by wait_sec) filter (where wait_sec is not null) as p90
    from (${turnsSql(s)}) w group by 1`);
  const by = new Map(rowsOf<Record<string, unknown>>(res).map((r) => [String(r.day), r]));
  return days(s).map((day) => ({
    day,
    medianSec: num(by.get(day)?.median),
    p90Sec: num(by.get(day)?.p90),
  }));
}

/** Per teammate: replies sent, chats replied in, and their median reply time. */
export async function teammates(ctx: AppContext, s: Scope) {
  const [sent, waits] = await Promise.all([
    ctx.db.execute(sql`
      select m.sender_user_id as id, u.name, u.image, count(*) as replies,
        count(distinct m.conversation_id) as chats
      from ${schema.message} m join ${schema.user} u on u.id = m.sender_user_id
      where ${messageScope(s)} and m.direction = 'outbound' and m.sender_type = 'user' and m.type <> 'note'
      group by 1, 2, 3 order by replies desc limit 50`),
    ctx.db.execute(sql`
      select sender_user_id as id, percentile_cont(0.5) within group (order by wait_sec) as median
      from (${turnsSql(s)}) w where sender_type = 'user' group by 1`),
  ]);
  const median = new Map(rowsOf<Record<string, unknown>>(waits).map((r) => [String(r.id), num(r.median)]));
  return rowsOf<Record<string, unknown>>(sent).map((r) => ({
    id: String(r.id),
    name: (r.name as string | null) ?? "Teammate",
    image: (r.image as string | null) ?? null,
    replies: n(r.replies),
    chats: n(r.chats),
    replyMedianSec: median.get(String(r.id)) ?? null,
  }));
}

// ------------------------------------------------------------------ by day

/** Every local day of the period, oldest first. */
export function days(s: Pick<Scope, "from" | "to">): string[] {
  const out: string[] = [];
  for (let d = s.from; d <= s.to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}

export async function daily(ctx: AppContext, s: Scope) {
  const { start, end } = bounds(s);
  const [chats, opened, closed] = await Promise.all([
    ctx.db.execute(sql`
      select day::text as day, count(*) filter (where asked) as conversations,
        count(*) filter (where ai) as ai, count(*) filter (where team) as team, sum(n_in) as messages_in
      from (
        select ${localDay(sql`m.sent_at`, s.tz)} as day, m.conversation_id,
          bool_or(m.direction = 'inbound') as asked,
          bool_or(m.direction = 'outbound' and m.sender_type = 'ai_agent' and m.type <> 'note') as ai,
          bool_or(m.direction = 'outbound' and m.sender_type = 'user' and m.type <> 'note') as team,
          count(*) filter (where m.direction = 'inbound') as n_in
        from ${schema.message} m where ${messageScope(s)} group by 1, 2
      ) d group by 1`),
    ctx.db.execute(sql`
      select ${localDay(sql`created_at`, s.tz)}::text as day, count(*) as n from ${schema.conversation}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId} and kind = 'direct'
        and created_at >= ${ts(start)} and created_at < ${ts(end)} group by 1`),
    ctx.db.execute(sql`
      select ${localDay(sql`closed_at`, s.tz)}::text as day, count(*) as n from ${schema.conversation}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId}
        and closed_at >= ${ts(start)} and closed_at < ${ts(end)} group by 1`),
  ]);
  const c = new Map(rowsOf<Record<string, unknown>>(chats).map((r) => [String(r.day), r]));
  const o = new Map(rowsOf<Record<string, unknown>>(opened).map((r) => [String(r.day), n(r.n)]));
  const x = new Map(rowsOf<Record<string, unknown>>(closed).map((r) => [String(r.day), n(r.n)]));
  return days(s).map((day) => ({
    day,
    conversations: n(c.get(day)?.conversations),
    ai: n(c.get(day)?.ai),
    team: n(c.get(day)?.team),
    messagesIn: n(c.get(day)?.messages_in),
    opened: o.get(day) ?? 0,
    closed: x.get(day) ?? 0,
  }));
}

/** Customer messages by weekday (1 Monday … 7 Sunday) and local hour. */
export async function busiestHours(ctx: AppContext, s: Scope) {
  const res = await ctx.db.execute(sql`
    select extract(isodow from (m.sent_at at time zone 'UTC') at time zone ${s.tz})::int as dow,
      extract(hour from (m.sent_at at time zone 'UTC') at time zone ${s.tz})::int as hour, count(*) as n
    from ${schema.message} m where ${messageScope(s)} and m.direction = 'inbound' group by 1, 2`);
  return rowsOf<Record<string, unknown>>(res).map((r) => ({ dow: n(r.dow), hour: n(r.hour), count: n(r.n) }));
}

// ------------------------------------------------------------------ AI agent

export async function aiAgentReport(ctx: AppContext, s: Scope) {
  const { start, end } = bounds(s);
  const handoff = chatState.isHandoffNote("m");
  const agent = (col: string) => (s.agentId ? sql`and ${sql.raw(col)} = ${s.agentId}` : sql``);
  const [chats, reasons, credits, calls, gaps, questions, bookings] = await Promise.all([
    ctx.db.execute(sql`
      with per as (
        select m.conversation_id,
          bool_or(m.direction = 'outbound' and m.sender_type = 'ai_agent' and m.type <> 'note' ${agentOnly(s)}) as ai,
          bool_or(m.direction = 'outbound' and m.sender_type = 'user' and m.type <> 'note') as team,
          bool_or(${handoff} ${agentOnly(s)}) as handed,
          count(*) filter (where m.direction = 'outbound' and m.sender_type = 'ai_agent' and m.type <> 'note' ${agentOnly(s)}) as replies
        from ${schema.message} m where ${messageScope(s)} group by 1
      )
      select count(*) filter (where ai) as chats, coalesce(sum(replies), 0) as replies,
        count(*) filter (where ai and not team and not handed) as ai_only,
        count(*) filter (where handed) as handed,
        count(*) filter (where ai and team and not handed) as team_joined
      from per`),
    ctx.db.execute(sql`
      select lower(trim(coalesce(m.content -> 'handoff' ->> 'reason',
        substring(m.content ->> 'text' from ' handed this (?:chat|call) over: ([^\n]*?)\\.?(?:\n|$)')))) as reason,
        count(*) as n
      from ${schema.message} m where ${messageScope(s)} and ${handoff} ${agentOnly(s)}
      group by 1 order by n desc limit 8`),
    ctx.db.execute(sql`
      select ${localDay(sql`created_at`, s.tz)}::text as day, coalesce(sum(credits), 0) as credits
      from ${schema.aiUsage}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId}
        and created_at >= ${ts(start)} and created_at < ${ts(end)} ${agent("agent_id")}
      group by 1`),
    ctx.db.execute(sql`
      select count(*) as n, coalesce(sum(duration_sec), 0) as seconds from ${schema.call}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId} and answered_by_agent_id is not null
        and ringing_at >= ${ts(start)} and ringing_at < ${ts(end)} ${agent("answered_by_agent_id")}`),
    ctx.db.execute(sql`
      select count(*) as n, count(*) filter (where resolved_at is null) as open from ${schema.aiGap}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId}
        and created_at >= ${ts(start)} and created_at < ${ts(end)} ${agent("agent_id")}`),
    ctx.db.execute(sql`
      select min(question) as question, count(*) as n, max(created_at) as last_at from ${schema.aiGap}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId} and resolved_at is null
        and created_at >= ${ts(start)} and created_at < ${ts(end)} ${agent("agent_id")}
      group by lower(trim(question)) order by n desc, last_at desc limit 10`),
    ctx.db.execute(sql`
      select count(*) as n from ${schema.booking}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId} and booked_by = 'ai'
        and created_at >= ${start.toISOString()}::timestamptz and created_at < ${end.toISOString()}::timestamptz`),
  ]);
  const c = rowsOf<Record<string, unknown>>(chats)[0] ?? {};
  const k = rowsOf<Record<string, unknown>>(calls)[0] ?? {};
  const g = rowsOf<Record<string, unknown>>(gaps)[0] ?? {};
  const byDay = new Map(rowsOf<Record<string, unknown>>(credits).map((r) => [String(r.day), n(r.credits)]));
  return {
    chats: n(c.chats),
    replies: n(c.replies),
    aiOnly: n(c.ai_only),
    handedOver: n(c.handed),
    teamJoined: n(c.team_joined),
    reasons: rowsOf<Record<string, unknown>>(reasons).map((r) => ({
      reason: (r.reason as string | null) || "no reason given",
      count: n(r.n),
    })),
    credits: days(s).map((day) => ({ day, credits: byDay.get(day) ?? 0 })),
    calls: { count: n(k.n), minutes: Math.round(n(k.seconds) / 60) },
    gaps: { count: n(g.n), open: n(g.open) },
    questions: rowsOf<Record<string, unknown>>(questions).map((r) => ({
      question: String(r.question),
      count: n(r.n),
    })),
    bookings: n(rowsOf<{ n: unknown }>(bookings)[0]?.n),
  };
}

// ------------------------------------------------------------------ campaigns

export async function campaignsReport(ctx: AppContext, s: Scope) {
  const { start, end } = bounds(s);
  const B = schema.broadcast;
  const [broadcasts, optOuts, automations] = await Promise.all([
    ctx.db.execute(sql`
      select id, name, status, kind, started_at, completed_at, total, sent, delivered, read, replied, failed,
        skipped, held_back, winner
      from ${B}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId}
        and started_at >= ${ts(start)} and started_at < ${ts(end)}
      order by started_at desc limit 100`),
    ctx.db.execute(sql`
      select count(*) as n from ${schema.contactOptOut} o join ${schema.contact} k on k.id = o.contact_id
      where k.organization_id = ${s.orgId} and k.branch_id = ${s.branchId}
        and o.created_at >= ${ts(start)} and o.created_at < ${ts(end)}`),
    ctx.db.execute(sql`
      select id, name, status from ${schema.automation}
      where organization_id = ${s.orgId} and branch_id = ${s.branchId} and status <> 'archived'`),
  ]);
  const autos = rowsOf<{ id: string; name: string; status: string }>(automations);
  const runs = autos.length
    ? ((await ctx.kairos.sql
        .unsafe(
          `select labels->>'automationId' as id, count(*)::int as runs,
             count(*) filter (where status = 'completed')::int as completed,
             count(*) filter (where status = 'failed')::int as failed
           from kairos.run
           where tenant_id = $1 and workflow = $2 and labels->>'automationId' = any($3::text[])
             and not (labels ? 'test') and created_at >= $4 and created_at < $5
           group by 1`,
          [
            s.orgId,
            automationWorkflows.run.name,
            autos.map((a) => a.id),
            start.toISOString(),
            end.toISOString(),
          ],
        )
        .catch(() => [])) as unknown as { id: string; runs: number; completed: number; failed: number }[])
    : [];
  const runOf = new Map(runs.map((r) => [r.id, r]));
  const list = rowsOf<Record<string, unknown>>(broadcasts).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    status: String(r.status),
    kind: String(r.kind),
    startedAt: r.started_at
      ? new Date(`${String(r.started_at).replace(" ", "T").replace(/Z?$/, "Z")}`).toISOString()
      : null,
    total: n(r.total),
    sent: n(r.sent),
    delivered: n(r.delivered),
    read: n(r.read),
    replied: n(r.replied),
    failed: n(r.failed),
    skipped: n(r.skipped),
    heldBack: n(r.held_back),
    winner: (r.winner as { variant?: string } | null)?.variant ?? null,
  }));
  const sum = (k: "sent" | "delivered" | "read" | "replied" | "failed") => list.reduce((a, b) => a + b[k], 0);
  return {
    broadcasts: list,
    totals: {
      broadcasts: list.length,
      sent: sum("sent"),
      delivered: sum("delivered"),
      read: sum("read"),
      replied: sum("replied"),
      failed: sum("failed"),
      optOuts: n(rowsOf<{ n: unknown }>(optOuts)[0]?.n),
    },
    automations: autos.map((a) => ({
      id: a.id,
      name: a.name,
      status: a.status,
      runs: runOf.get(a.id)?.runs ?? 0,
      completed: runOf.get(a.id)?.completed ?? 0,
      failed: runOf.get(a.id)?.failed ?? 0,
    })),
  };
}
