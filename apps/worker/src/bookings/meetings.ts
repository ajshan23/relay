import { migrateDefinition } from "@relay/core/automations";
import {
  and,
  type CalendarDeps,
  type createDb,
  ensureCalendarWatch,
  eq,
  inArray,
  meetingsStartingBetween,
  schema,
  syncCalendarMeetings,
} from "@relay/db";
import type { RouterInput } from "../automations/runtime";

/*
 * "Google Meet meeting" automations, the calendar side (queue "calendar"):
 *   sync   one connection's changes (Google pinged, or the sweep): booked, moved and cancelled
 *          meetings each start the router, which runs the matching automations for the guests.
 *   sweep  every 15 minutes, for branches with a live meeting automation: renew Google's channel
 *          (when this server has a public https address) and read the changes, so a missed ping
 *          only delays a run.
 *   soon   every minute: meetings starting within an automation's "minutes before" start it, once
 *          per meeting time (Kairos idempotency), so a moved meeting is reminded again.
 */

type Db = ReturnType<typeof createDb>["db"];

export type CalendarJob = { connectionId?: string };

export type StartRouter = (
  input: RouterInput,
  opts: { tenantId: string; serialKey: string; idempotencyKey: string },
) => Promise<unknown>;

export function createMeetingJobs(o: {
  db: Db;
  deps: CalendarDeps;
  startRouter: StartRouter;
  /** Where Google pings (https only); null leaves it to the sweep. */
  webhookAddress: string | null;
  now?: () => Date;
}) {
  const { db, deps } = o;
  const now = () => o.now?.() ?? new Date();

  /** Live meeting automations, with their triggers. */
  async function liveAutomations(branchIds?: string[]) {
    const rows = await db
      .select({ a: schema.automation, v: schema.automationVersion })
      .from(schema.automation)
      .innerJoin(schema.automationVersion, eq(schema.automationVersion.id, schema.automation.liveVersionId))
      .where(
        and(
          eq(schema.automation.status, "live"),
          eq(schema.automation.triggerType, "google_meeting"),
          ...(branchIds ? [inArray(schema.automation.branchId, branchIds)] : []),
        ),
      );
    return rows.flatMap((r) => {
      let trigger: ReturnType<typeof migrateDefinition>["trigger"];
      try {
        trigger = migrateDefinition(r.v.definition).trigger;
      } catch {
        return [];
      }
      return trigger.type === "google_meeting" ? [{ a: r.a, trigger }] : [];
    });
  }

  async function sync(connectionId: string) {
    const [conn] = await db
      .select()
      .from(schema.calendarConnection)
      .where(eq(schema.calendarConnection.id, connectionId))
      .limit(1);
    if (!conn) return { status: "gone" };
    const { status, changes } = await syncCalendarMeetings(db, deps, conn, now());
    if (!changes.length) return { status, changes: 0 };
    const wanted = new Set((await liveAutomations([conn.branchId])).map((x) => x.trigger.event));
    let started = 0;
    for (const ch of changes) {
      if (!wanted.has(ch.event)) continue;
      const startsAt = ch.startsAt.toISOString();
      await o.startRouter(
        {
          kind: "meeting",
          organizationId: conn.organizationId,
          branchId: conn.branchId,
          meetingId: ch.meetingId,
          event: ch.event,
          startsAt,
        },
        {
          tenantId: conn.organizationId,
          serialKey: `meeting:${ch.meetingId}`,
          idempotencyKey: `meeting:${ch.meetingId}:${ch.event}:${startsAt}`,
        },
      );
      started++;
    }
    return { status, changes: changes.length, started };
  }

  async function sweep() {
    const live = await liveAutomations();
    const branchIds = [...new Set(live.map((x) => x.a.branchId))];
    if (!branchIds.length) return { connections: 0 };
    const conns = await db
      .select()
      .from(schema.calendarConnection)
      .where(
        and(
          inArray(schema.calendarConnection.branchId, branchIds),
          eq(schema.calendarConnection.status, "active"),
        ),
      );
    for (const conn of conns) {
      if (o.webhookAddress)
        await ensureCalendarWatch(db, deps, conn, o.webhookAddress, now()).catch((err) =>
          console.warn(`[meetings] watch for ${conn.id} failed:`, (err as Error).message),
        );
      await sync(conn.id).catch((err) =>
        console.warn(`[meetings] sync of ${conn.id} failed:`, (err as Error).message),
      );
    }
    return { connections: conns.length };
  }

  async function soon() {
    const at = now();
    let started = 0;
    for (const { a, trigger } of await liveAutomations()) {
      if (trigger.event !== "starts_soon" || !trigger.minutesBefore) continue;
      const until = new Date(at.getTime() + trigger.minutesBefore * 60_000);
      for (const m of await meetingsStartingBetween(db, a.branchId, at, until)) {
        const startsAt = m.startsAt.toISOString();
        await o.startRouter(
          {
            kind: "meeting",
            organizationId: a.organizationId,
            branchId: a.branchId,
            meetingId: m.id,
            event: "starts_soon",
            startsAt,
            automationId: a.id,
          },
          {
            tenantId: a.organizationId,
            serialKey: `meeting:${m.id}`,
            idempotencyKey: `meeting:${m.id}:soon:${a.id}:${startsAt}`,
          },
        );
        started++;
      }
    }
    return { started };
  }

  return {
    sync,
    sweep,
    soon,
    async process(job: { name: string; data: CalendarJob }) {
      if (job.name === "sync" && job.data.connectionId) return sync(job.data.connectionId);
      if (job.name === "sweep") return sweep();
      if (job.name === "soon") return soon();
      return null;
    },
  };
}

/** Google's ping address for this server, when it is publicly reachable over https. */
export function meetingWebhookAddress(webUrl: string): string | null {
  const base = webUrl.replace(/\/$/, "");
  if (!base.startsWith("https://") || /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(base)) return null;
  return `${base}/webhooks/google-calendar`;
}
