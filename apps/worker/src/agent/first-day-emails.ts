import { isOpenAt, localTime, nextDate, zonedTime } from "@relay/core/bookings";
import { withoutPersonal } from "@relay/core/chat-lessons";
import {
  type FirstDayEmail,
  firstDayWindows,
  morningDue,
  nobodysAddress,
  reminderDue,
  setupStage,
} from "@relay/core/first-day";
import { relayUnsubscribeToken } from "@relay/core/unsubscribe";
import { and, asc, type createDb, desc, eq, gte, inArray, isNull, ne, schema, sql } from "@relay/db";
import type { EmailData, EmailKind, EmailOutbox } from "@relay/email";
import { reportError } from "@relay/errors";

/*
 * The two emails that follow a business's first day, looked for every 15 minutes:
 *   morning    the morning after the agent answered her first customer: what she did that day, and the
 *              questions she couldn't answer. Never when there's nothing to tell.
 *   reminder   a business that stopped halfway through setting up hears once about the one next step.
 * Each goes to a business's owners, once ever (first_day_email), and never to someone who unsubscribed.
 */

type Db = ReturnType<typeof createDb>["db"];
type Person = { id: string; email: string };

/** Questions shown in the email; the rest are in Relay. */
const QUESTIONS = 3;

const rowsOf = <T>(res: unknown): T[] =>
  (Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? [])) as T[];
/** An instant as the database's zone-less UTC timestamp. */
const ts = (d: Date) => sql`(${d.toISOString()}::timestamptz at time zone 'UTC')`;

export function createFirstDayEmails(d: {
  db: Db;
  outbox: Pick<EmailOutbox, "queueEmail">;
  webUrl: string;
  /** Signs the unsubscribe links. */
  secret: string;
}) {
  const { db } = d;
  const link = (path: string) => `${d.webUrl}${path}`;

  /** The owners to write to about this: confirmed address, not unsubscribed, hasn't had this one. */
  async function owners(organizationId: string, kind: FirstDayEmail): Promise<Person[]> {
    const M = schema.member;
    const U = schema.user;
    const out = schema.emailOptOut;
    const had = schema.firstDayEmail;
    const rows = await db
      .select({ id: U.id, email: U.email, role: M.role })
      .from(M)
      .innerJoin(U, eq(U.id, M.userId))
      .leftJoin(out, eq(out.userId, U.id))
      .leftJoin(had, and(eq(had.organizationId, M.organizationId), eq(had.userId, U.id), eq(had.kind, kind)))
      .where(
        and(
          eq(M.organizationId, organizationId),
          eq(U.emailVerified, true),
          isNull(out.userId),
          isNull(had.userId),
        ),
      );
    return rows.filter((p) => p.role.split(",").includes("owner") && !nobodysAddress(p.email));
  }

  /** Marks it as sent first, so two workers or a restart can never send it twice. */
  async function send<K extends EmailKind>(
    organizationId: string,
    person: Person,
    kind: FirstDayEmail,
    template: K,
    data: (unsubscribeUrl: string) => EmailData[K],
  ): Promise<boolean> {
    const T = schema.firstDayEmail;
    const [mine] = await db
      .insert(T)
      .values({ organizationId, userId: person.id, kind })
      .onConflictDoNothing()
      .returning({ at: T.at });
    if (!mine) return false;
    try {
      const url = link(`/u/${relayUnsubscribeToken(d.secret, person.id)}`);
      await d.outbox.queueEmail(template, person.email, data(url), { organizationId, userId: person.id });
      return true;
    } catch (err) {
      // It never reached the queue: the next sweep may try again.
      await db
        .delete(T)
        .where(and(eq(T.organizationId, organizationId), eq(T.userId, person.id), eq(T.kind, kind)));
      throw err;
    }
  }

  // ---------------------------------------------------------------- the morning after

  /** What the agent did for customers that day, in the branch she answered the most in. */
  async function dayOf(organizationId: string, firstAt: Date) {
    const B = schema.branch;
    const branches = await db
      .select({ id: B.id, timezone: B.timezone })
      .from(B)
      .where(eq(B.organizationId, organizationId));
    const [live] = await db
      .select({ at: schema.startMilestone.at })
      .from(schema.startMilestone)
      .where(
        and(eq(schema.startMilestone.organizationId, organizationId), eq(schema.startMilestone.step, "live")),
      );
    const days = await Promise.all(
      branches.map(async (b) => {
        const tz = b.timezone || "UTC";
        const { date } = localTime(firstAt, tz);
        const dayStart = zonedTime(date, 0, tz);
        // Before going live she answered only the people testing her.
        const from = live && live.at > dayStart ? live.at : dayStart;
        const to = zonedTime(nextDate(date), 0, tz);
        const res = await db.execute(sql`
          select m.conversation_id as chat, m.sent_at at time zone 'UTC' as at,
            m.content ->> 'aiAgentId' as agent, m.type = 'note' as note
          from message m join conversation c on c.id = m.conversation_id
          where m.organization_id = ${organizationId} and c.branch_id = ${b.id}
            and m.direction = 'outbound' and m.sender_type = 'ai_agent' and m.status <> 'failed'
            and (m.type <> 'note' or m.content -> 'handoff' is not null)
            and m.sent_at >= ${ts(from)} and m.sent_at < ${ts(to)}
          order by m.sent_at`);
        const rows = rowsOf<{ chat: string; at: string | Date; agent: string | null; note: boolean }>(res);
        return { branch: b, tz, from, to, rows, replies: rows.filter((r) => !r.note) };
      }),
    );
    const best = days.sort((a, b) => b.replies.length - a.replies.length)[0];
    return best?.replies.length ? best : null;
  }

  async function morning(organizationId: string, organizationName: string, firstAt: Date) {
    const people = await owners(organizationId, "morning");
    if (!people.length) return 0;
    const day = await dayOf(organizationId, firstAt);
    if (!day) return 0;
    const inBranch = <T extends { organizationId: typeof G.organizationId; branchId: typeof G.branchId }>(
      t: T,
    ) => and(eq(t.organizationId, organizationId), eq(t.branchId, day.branch.id));
    const G = schema.aiGap;
    const BS = schema.bookingSetting;
    const agentId = day.replies.find((r) => r.agent)?.agent;
    const [agents, hours, bookings, gaps] = await Promise.all([
      db
        .select({ id: schema.aiAgent.id, name: schema.aiAgent.name })
        .from(schema.aiAgent)
        .where(inBranch(schema.aiAgent as never)),
      db
        .select({ hours: BS.hours, closedDates: BS.closedDates })
        .from(BS)
        .where(eq(BS.branchId, day.branch.id)),
      db.execute(sql`
        select count(*)::int as n from booking
        where organization_id = ${organizationId} and branch_id = ${day.branch.id} and booked_by = 'ai'
          and created_at >= ${ts(day.from)} and created_at < ${ts(day.to)}`),
      db
        .select({ question: G.question, name: schema.contact.name })
        .from(G)
        .leftJoin(schema.conversation, eq(schema.conversation.id, G.conversationId))
        .leftJoin(schema.contact, eq(schema.contact.id, schema.conversation.contactId))
        .where(
          and(
            inBranch(G),
            isNull(G.resolvedAt),
            gte(G.createdAt, day.from),
            sql`${G.createdAt} < ${ts(day.to)}`,
          ),
        )
        .orderBy(asc(G.createdAt)),
    ]);
    const chats = new Set(day.replies.map((r) => r.chat));
    const open = hours[0];
    const closed = open?.hours.length
      ? new Set(
          day.replies
            .filter((r) => !isOpenAt({ ...open, timezone: day.tz }, new Date(r.at)))
            .map((r) => r.chat),
        ).size
      : null;
    // An email travels further than Relay's own screens: no numbers, addresses or names of customers.
    const none = { phones: new Set<string>(), emails: new Set<string>(), links: new Set<string>() };
    const questions = [
      ...new Map(
        gaps.map((g) => {
          const q = withoutPersonal(g.question, g.name ? [g.name] : [], none).trim();
          return [q.toLowerCase(), q.length > 160 ? `${q.slice(0, 157).trim()}…` : q] as const;
        }),
      ).values(),
    ].filter(Boolean);
    const agentName = (agents.find((a) => a.id === agentId) ?? agents[0])?.name ?? "Mira";
    let sent = 0;
    for (const p of people)
      if (
        await send(organizationId, p, "morning", "first-morning", (unsubscribeUrl) => ({
          agentName,
          organizationName,
          chats: chats.size,
          afterClosing: closed,
          bookings: rowsOf<{ n: number }>(bookings)[0]?.n ?? 0,
          handedOver: new Set(day.rows.filter((r) => r.note).map((r) => r.chat)).size,
          questions: questions.slice(0, QUESTIONS),
          questionCount: questions.length,
          yesterdayUrl: link("/today?view=yesterday"),
          improveUrl: link("/agents?view=improve"),
          unsubscribeUrl,
        }))
      )
        sent++;
    return sent;
  }

  // ---------------------------------------------------------------- stopped halfway

  /** What she knows, for "She already knows…": only what the reading really found. */
  async function knows(organizationId: string): Promise<string[]> {
    const R = schema.learnRun;
    const [run] = await db
      .select({ facts: R.facts })
      .from(R)
      .where(and(eq(R.organizationId, organizationId), eq(R.status, "ready")))
      .orderBy(desc(R.createdAt))
      .limit(1);
    const f = run?.facts;
    if (!f) return [];
    const things = { service: "services", product: "products", menu_item: "dishes" }[f.sells] ?? "services";
    const found = f.services?.length ?? 0;
    return [
      ...(found > 1 ? [`${found} of your ${things}`] : []),
      ...(f.hours.length ? ["your opening hours"] : []),
      ...(f.address ? ["your address"] : []),
    ];
  }

  async function reminder(org: { id: string; name: string; createdAt: Date }, now: Date) {
    const CA = schema.channelAccount;
    const A = schema.aiAgent;
    const [steps, branches, channels, agents] = await Promise.all([
      db.select().from(schema.startMilestone).where(eq(schema.startMilestone.organizationId, org.id)),
      db
        .select({ timezone: schema.branch.timezone })
        .from(schema.branch)
        .where(eq(schema.branch.organizationId, org.id))
        .orderBy(asc(schema.branch.createdAt))
        .limit(1),
      db
        .select({ at: CA.createdAt, type: CA.type })
        .from(CA)
        .where(
          and(
            eq(CA.organizationId, org.id),
            inArray(CA.type, ["whatsapp", "webchat"]),
            ne(CA.status, "disconnected"),
          ),
        ),
      db.select({ status: A.status, name: A.name }).from(A).where(eq(A.organizationId, org.id)),
    ]);
    const last = new Date(
      Math.max(...[org.createdAt, ...steps.map((s) => s.at), ...channels.map((ch) => ch.at)].map(Number)),
    );
    if (!reminderDue({ joined: org.createdAt, last, now }, branches[0]?.timezone || "UTC")) return 0;
    // On their website she's reachable already; the emails' next steps are all about WhatsApp.
    const whatsapp = channels.some((ch) => ch.type === "whatsapp");
    if (!whatsapp && channels.length) return 0;
    const stage = setupStage({
      steps: Object.fromEntries(steps.map((s) => [s.step, s.at])),
      whatsapp,
      agents: agents.map((a) => a.status),
    });
    if (!stage) return 0;
    const people = await owners(org.id, "reminder");
    if (!people.length) return 0;
    const known = stage === "learn" ? [] : await knows(org.id);
    const path = {
      learn: "/start",
      connect: "/settings/channels",
      test: "/agents?view=go-live&test=1",
      choose: "/agents?view=go-live",
    }[stage];
    let sent = 0;
    for (const p of people)
      if (
        await send(org.id, p, "reminder", "finish-setup", (unsubscribeUrl) => ({
          stage,
          agentName: agents[0]?.name ?? "Mira",
          organizationName: org.name,
          knows: known,
          url: link(path),
          unsubscribeUrl,
        }))
      )
        sent++;
    return sent;
  }

  /** One look: whose morning it is, and who stopped halfway. One business's trouble never stops the rest. */
  return async function sweep(now = new Date()): Promise<{ mornings: number; reminders: number }> {
    const O = schema.organization;
    const S = schema.startMilestone;
    const B = schema.branch;
    const result = { mornings: 0, reminders: 0 };
    const attempt = async (organizationId: string, work: () => Promise<number>) => {
      try {
        return await work();
      } catch (err) {
        void reportError(err, { area: "first-day emails", orgId: organizationId });
        return 0;
      }
    };

    const firsts = await db
      .select({ id: O.id, name: O.name, at: S.at, timezone: B.timezone })
      .from(S)
      .innerJoin(O, eq(O.id, S.organizationId))
      .innerJoin(B, eq(B.organizationId, O.id))
      .where(
        and(eq(S.step, "first_customer"), gte(S.at, new Date(now.getTime() - firstDayWindows.morningMs))),
      );
    const seen = new Set<string>();
    for (const f of firsts) {
      if (seen.has(f.id) || !morningDue(f.at, f.timezone || "UTC", now)) continue;
      seen.add(f.id);
      result.mornings += await attempt(f.id, () => morning(f.id, f.name, f.at));
    }

    const young = await db
      .select({ id: O.id, name: O.name, createdAt: O.createdAt })
      .from(O)
      .where(gte(O.createdAt, new Date(now.getTime() - firstDayWindows.reminderMs)));
    for (const o of young) result.reminders += await attempt(o.id, () => reminder(o, now));
    if (result.mornings || result.reminders)
      console.log(`first-day emails: ${result.mornings} morning, ${result.reminders} reminders`);
    return result;
  };
}
