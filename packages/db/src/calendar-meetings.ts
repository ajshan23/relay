import { createHmac, randomUUID } from "node:crypto";
import { newId } from "@relay/core";
import {
  GoogleError,
  listGoogleEventChanges,
  meetingFromGoogle,
  stopGoogleChannel,
  watchGoogleEvents,
} from "@relay/core/google-calendar";
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { accessTokenFor, type CalendarDeps, type ConnectionRow } from "./booking-calendar";
import type { createDb } from "./client";
import { booking, calendarConnection, calendarMeeting } from "./schema";

/*
 * Meetings made in a branch's Google Calendar itself (not Relay's bookings), for "Google Meet meeting"
 * automations. Google pings a webhook when the calendar changes (a channel renewed before it ends);
 * the worker then reads what changed with Google's sync token and keeps calendar_meeting current,
 * reporting meetings booked, moved and cancelled. A sweep every 15 minutes does the same, so a missed
 * ping only delays a run. The first read records what is already there and starts nothing.
 */

type Db = ReturnType<typeof createDb>["db"];

export type MeetingEvent = "booked" | "rescheduled" | "cancelled";
export type MeetingChange = { meetingId: string; event: MeetingEvent; startsAt: Date };
export type MeetingRow = typeof calendarMeeting.$inferSelect;

/** How far back a full read goes (a meeting moved from yesterday to tomorrow still counts as moved). */
const LOOK_BACK_MS = 24 * 60 * 60_000;
/** Meetings that ended this long ago are forgotten. */
const KEEP_MS = 7 * 24 * 60 * 60_000;

/** Relay's own booking events ("rb" + the booking id's hex): they have their own reminders. */
const relayEventId = /^rb(?:[0-9a-f]{2})+$/;

export async function syncCalendarMeetings(
  db: Db,
  deps: CalendarDeps,
  conn: ConnectionRow,
  now = new Date(),
): Promise<{ status: "synced" | "skipped"; changes: MeetingChange[] }> {
  if (conn.status !== "active" || !conn.calendarId) return { status: "skipped", changes: [] };
  const token = await accessTokenFor(db, deps, conn);
  if (!token) return { status: "skipped", changes: [] };
  const calendarId = conn.calendarId;
  // Never read before: record what's there, start nothing.
  const first = !conn.syncToken && !conn.syncedAt;
  const timeMin = new Date(now.getTime() - LOOK_BACK_MS);
  let read: Awaited<ReturnType<typeof listGoogleEventChanges>>;
  try {
    read = await listGoogleEventChanges(deps.google, token, calendarId, {
      syncToken: conn.syncToken,
      timeMin,
    });
  } catch (err) {
    // Google dropped the token (it expires, or sharing changed): read everything again. Meetings
    // already kept are compared as usual, so only genuinely new ones count as booked.
    if (!(err instanceof GoogleError && err.status === 410)) throw err;
    read = await listGoogleEventChanges(deps.google, token, calendarId, { timeMin });
  }

  const ids = read.events.map((e) => e.id);
  const own = new Set(ids.filter((id) => relayEventId.test(id)));
  if (ids.length) {
    const booked = await db
      .select({ id: booking.externalEventId })
      .from(booking)
      .where(and(eq(booking.organizationId, conn.organizationId), inArray(booking.externalEventId, ids)));
    for (const b of booked) if (b.id) own.add(b.id);
  }
  const kept = ids.length
    ? await db
        .select()
        .from(calendarMeeting)
        .where(and(eq(calendarMeeting.connectionId, conn.id), inArray(calendarMeeting.googleEventId, ids)))
    : [];
  const byEvent = new Map(kept.map((m) => [m.googleEventId, m]));

  const changes: MeetingChange[] = [];
  for (const raw of read.events) {
    if (own.has(raw.id)) continue;
    const m = meetingFromGoogle(raw);
    const before = byEvent.get(raw.id);
    if (m.status === "cancelled") {
      // Google sends a cancelled event with little more than its id.
      if (before && before.status === "confirmed") {
        await db
          .update(calendarMeeting)
          .set({ status: "cancelled", updatedAt: now })
          .where(eq(calendarMeeting.id, before.id));
        if (!first && before.startsAt > now)
          changes.push({ meetingId: before.id, event: "cancelled", startsAt: before.startsAt });
      }
      continue;
    }
    // All-day events aren't meetings.
    if (!m.startsAt) continue;
    const fields = {
      status: "confirmed" as const,
      title: m.title,
      startsAt: m.startsAt,
      endsAt: m.endsAt,
      meetUrl: m.meetUrl,
      guests: m.guests,
      organizerEmail: m.organizerEmail,
      updatedAt: now,
    };
    if (!before) {
      const id = newId("calendarMeeting");
      const inserted = await db
        .insert(calendarMeeting)
        .values({
          id,
          organizationId: conn.organizationId,
          branchId: conn.branchId,
          connectionId: conn.id,
          googleEventId: raw.id,
          ...fields,
        })
        .onConflictDoNothing()
        .returning({ id: calendarMeeting.id });
      if (inserted[0] && !first && m.startsAt > now)
        changes.push({ meetingId: id, event: "booked", startsAt: m.startsAt });
      continue;
    }
    await db.update(calendarMeeting).set(fields).where(eq(calendarMeeting.id, before.id));
    if (first || m.startsAt <= now) continue;
    if (before.status === "cancelled")
      changes.push({ meetingId: before.id, event: "booked", startsAt: m.startsAt });
    else if (before.startsAt.getTime() !== m.startsAt.getTime())
      changes.push({ meetingId: before.id, event: "rescheduled", startsAt: m.startsAt });
  }

  await db
    .update(calendarConnection)
    .set({ syncToken: read.nextSyncToken, syncedAt: now, updatedAt: now })
    .where(eq(calendarConnection.id, conn.id));
  await db
    .delete(calendarMeeting)
    .where(
      and(
        eq(calendarMeeting.connectionId, conn.id),
        lt(calendarMeeting.startsAt, new Date(now.getTime() - KEEP_MS)),
      ),
    );
  return { status: "synced", changes };
}

/** The secret a channel's pings carry (X-Goog-Channel-Token), so nobody else can trigger reads. */
export function calendarWatchToken(secretKey: string, channelId: string): string {
  return createHmac("sha256", secretKey).update(`google-calendar:${channelId}`).digest("base64url");
}

const WATCH_TTL_S = 7 * 24 * 60 * 60;
/** Renew a channel this long before it ends. */
const RENEW_MS = 24 * 60 * 60_000;

/**
 * Makes sure Google pings `address` when the calendar changes: a new channel when there is none, it
 * is about to end, or it was for another calendar. Returns whether a new one was made.
 */
export async function ensureCalendarWatch(
  db: Db,
  deps: CalendarDeps,
  conn: ConnectionRow,
  address: string,
  now = new Date(),
): Promise<boolean> {
  if (conn.status !== "active" || !conn.calendarId) return false;
  if (conn.watchChannelId && conn.watchExpiresAt && conn.watchExpiresAt.getTime() - now.getTime() > RENEW_MS)
    return false;
  const token = await accessTokenFor(db, deps, conn);
  if (!token) return false;
  const id = randomUUID();
  const made = await watchGoogleEvents(deps.google, token, conn.calendarId, {
    id,
    address,
    token: calendarWatchToken(deps.secretKey, id),
    ttlSeconds: WATCH_TTL_S,
  });
  await db
    .update(calendarConnection)
    .set({
      watchChannelId: id,
      watchResourceId: made.resourceId,
      watchExpiresAt: made.expiresAt,
      updatedAt: now,
    })
    .where(eq(calendarConnection.id, conn.id));
  // The old channel overlaps the new one until it's stopped.
  if (conn.watchChannelId && conn.watchResourceId)
    await stopGoogleChannel(deps.google, token, {
      id: conn.watchChannelId,
      resourceId: conn.watchResourceId,
    }).catch(() => {});
  return true;
}

/**
 * Forgets the calendar's meetings and stops its channel (the calendar changed or was disconnected):
 * the next read starts fresh. Best effort with Google; the channel ends by itself within a week.
 */
export async function resetCalendarMeetings(
  db: Db,
  deps: CalendarDeps | null,
  conn: ConnectionRow,
  token: string | null,
) {
  if (deps && token && conn.watchChannelId && conn.watchResourceId)
    await stopGoogleChannel(deps.google, token, {
      id: conn.watchChannelId,
      resourceId: conn.watchResourceId,
    }).catch(() => {});
  await db.delete(calendarMeeting).where(eq(calendarMeeting.connectionId, conn.id));
  await db
    .update(calendarConnection)
    .set({
      syncToken: null,
      syncedAt: null,
      watchChannelId: null,
      watchResourceId: null,
      watchExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(eq(calendarConnection.id, conn.id));
}

/** The connection a ping is for, when its token is right. */
export async function connectionForPing(db: Db, secretKey: string, channelId: string, token: string) {
  if (!channelId || !token || token !== calendarWatchToken(secretKey, channelId)) return null;
  const [c] = await db
    .select()
    .from(calendarConnection)
    .where(eq(calendarConnection.watchChannelId, channelId))
    .limit(1);
  return c ?? null;
}

/** Upcoming meetings in a window, for "before it starts" automations. */
export async function meetingsStartingBetween(db: Db, branchId: string, from: Date, to: Date) {
  return db
    .select()
    .from(calendarMeeting)
    .where(
      and(
        eq(calendarMeeting.branchId, branchId),
        eq(calendarMeeting.status, "confirmed"),
        sql`${calendarMeeting.startsAt} > ${from.toISOString()}`,
        sql`${calendarMeeting.startsAt} <= ${to.toISOString()}`,
      ),
    );
}
