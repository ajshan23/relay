import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { encryptSecret } from "@relay/core";
import { type AutomationDefinition, emptyDefinition } from "@relay/core/automations";
import {
  type CalendarDeps,
  calendarWatchToken,
  connectionForPing,
  createDb,
  eq,
  schema,
  sql,
} from "@relay/db";
import { createFakeGoogle } from "../../../packages/core/test/fake-google";
import { createAutomations } from "../src/automations/runtime";
import { createMeetingJobs } from "../src/bookings/meetings";

/*
 * "Google Meet meeting" automations on the local drill database with a pretend Google: the first read
 * starts nothing, a new meeting runs for its guests who are contacts (a chat is opened for one who never
 * wrote), Relay's own booking events are left alone, a cancel and "30 minutes before" run once each,
 * Meet-only skips meetings without a link, and a dropped sync token reads everything again without
 * repeating anything. Nothing is sent anywhere: the steps add notes.
 */
const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(URL);
const google = createFakeGoogle();
const key = randomBytes(32).toString("base64");
const deps: CalendarDeps = { google: google.config, secretKey: key, appUrl: "https://app.test" };
const automations = createAutomations({
  db,
  redis: { publish: async () => 0 },
  outbox: { add: async () => ({}) } as never,
  outboxJobOptions: {},
  databaseUrl: URL,
  listenUrl: URL,
  signals: { add: async () => ({}) as never },
  canType: () => true,
});
const worker = automations.worker();
let clock = new Date("2030-03-04T06:00:00Z");
const jobs = createMeetingJobs({
  db,
  deps,
  webhookAddress: "https://app.test/webhooks/google-calendar",
  startRouter: (input, opts) => automations.kairos.start(automations.router, input, opts),
  now: () => clock,
});

const T = `m${Date.now().toString(36)}`;
const ids = {
  org: `org_${T}`,
  branch: `br_${T}`,
  channel: `ch_${T}`,
  conn: `cal_${T}`,
  asha: `ct_${T}_asha`,
  ravi: `ct_${T}_ravi`,
  ashaChat: `conv_${T}_asha`,
};
const hours = (h: number) => new Date(clock.getTime() + h * 3_600_000).toISOString();
const meet = (id: string, o: { at: number; guest?: string; meetLink?: boolean; title?: string }) => ({
  id,
  status: "confirmed",
  summary: o.title ?? "Treatment consultation",
  start: { dateTime: hours(o.at) },
  end: { dateTime: hours(o.at + 0.5) },
  organizer: { email: "owner@lumen.test", self: true },
  attendees: [
    { email: "owner@lumen.test", self: true, organizer: true },
    ...(o.guest ? [{ email: o.guest, displayName: "Guest" }] : []),
    { email: "room-1@resource.calendar.google.com", resource: true },
  ],
  ...(o.meetLink === false ? {} : { hangoutLink: `https://meet.google.com/${id}-abc` }),
});

async function live(name: string, trigger: AutomationDefinition["trigger"], note: string) {
  const def = emptyDefinition(trigger);
  def.rules = { ...def.rules, skipIfAssigned: false, skipIfInAnotherRun: false };
  def.nodes = [{ id: "note", type: "add_note", version: 1, config: { text: note } }];
  def.edges = [{ id: "e1", source: "trigger", sourceHandle: "next", target: "note" }];
  await db.insert(schema.automation).values({
    id: `aut_${T}_${name}`,
    organizationId: ids.org,
    branchId: ids.branch,
    name,
    channelAccountId: ids.channel,
    status: "live",
    draft: def,
    liveVersionId: `autv_${T}_${name}`,
    triggerType: "google_meeting",
  });
  await db.insert(schema.automationVersion).values({
    id: `autv_${T}_${name}`,
    automationId: `aut_${T}_${name}`,
    organizationId: ids.org,
    number: 1,
    definition: def,
    checksum: "test",
  });
}

/** Notes the automations added in a contact's chats. */
async function notes(contactId: string) {
  const rows = await db
    .select({ content: schema.message.content })
    .from(schema.message)
    .innerJoin(schema.conversation, eq(schema.conversation.id, schema.message.conversationId))
    .where(sql`${schema.conversation.contactId} = ${contactId} and ${schema.message.type} = 'note'`)
    .orderBy(schema.message.createdAt);
  return rows.map((r) => (r.content as { text: string }).text);
}

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}
/** Waits for every router and run so far to finish (nothing more is coming). */
async function settled() {
  await until("runs to finish", async () => {
    const runs = await automations.kairos.listRuns({
      status: ["queued", "running", "sleeping", "waiting"],
      limit: 50,
    });
    return !runs.some((r) => (r as { tenant_id?: string }).tenant_id === ids.org);
  });
}
const syncNow = () => jobs.sync(ids.conn);

before(async () => {
  await db
    .insert(schema.organization)
    .values({ id: ids.org, name: "Lumen Meetings Test", slug: `lumen-${T}`, createdAt: new Date() });
  await db.insert(schema.branch).values({
    id: ids.branch,
    organizationId: ids.org,
    name: "Marina",
    slug: `marina-${T}`,
    timezone: "Asia/Dubai",
  });
  await db.insert(schema.channelAccount).values({
    id: ids.channel,
    organizationId: ids.org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pn_${T}`,
    displayName: "Lumen meetings test",
    credentials: "test",
    status: "active",
    branchId: ids.branch,
    providerMeta: { wabaId: `waba_${T}` },
  });
  // Asha has written before; Ravi is only in the contacts (no chat yet).
  await db.insert(schema.contact).values([
    {
      id: ids.asha,
      organizationId: ids.org,
      branchId: ids.branch,
      name: "Asha",
      phone: "971500000101",
      email: "asha@example.test",
    },
    {
      id: ids.ravi,
      organizationId: ids.org,
      branchId: ids.branch,
      name: "Ravi",
      phone: "971500000102",
      email: "Ravi@Example.test",
    },
  ]);
  await db.insert(schema.contactIdentity).values({
    id: `cid_${T}_asha`,
    organizationId: ids.org,
    contactId: ids.asha,
    branchId: ids.branch,
    channelType: "whatsapp",
    scope: `waba_${T}`,
    externalId: "971500000101",
    phone: "971500000101",
  });
  await db.insert(schema.conversation).values({
    id: ids.ashaChat,
    organizationId: ids.org,
    branchId: ids.branch,
    channelAccountId: ids.channel,
    kind: "direct",
    contactId: ids.asha,
    contactIdentityId: `cid_${T}_asha`,
    status: "open",
  });
  await db.insert(schema.calendarConnection).values({
    id: ids.conn,
    organizationId: ids.org,
    branchId: ids.branch,
    accountEmail: "owner@lumen.test",
    refreshToken: encryptSecret("rt-1", key),
    calendarId: "owner@lumen.test",
    calendarName: "Lumen",
    calendars: [{ id: "owner@lumen.test", name: "Lumen", primary: true, timeZone: "Asia/Dubai" }],
    status: "active",
  });
  await live(
    "booked",
    { type: "google_meeting", event: "booked" },
    "Booked: {{meeting.title}}, {{meeting.when}}, {{meeting.meet_link}}",
  );
  await live("cancelled", { type: "google_meeting", event: "cancelled" }, "Cancelled: {{meeting.title}}");
  await live(
    "soon",
    { type: "google_meeting", event: "starts_soon", minutesBefore: 30 },
    "Starts at {{meeting.time}}: {{meeting.meet_link}}",
  );
  await automations.startWorker(worker);
});

after(async () => {
  await automations.kairos.close();
  await db.delete(schema.organization).where(eq(schema.organization.id, ids.org));
  await pg.end();
});

describe("Google Meet meeting automations", () => {
  it("records what's already in the calendar on the first read, and starts nothing", async () => {
    google.putEvent(meet("ev-old", { at: 30, guest: "asha@example.test" }));
    const first = await jobs.sweep();
    assert.equal(first.connections, 1);
    // The sweep watched the calendar: Google pings our address with a secret only we can check.
    const ch = google.state.channels[0];
    assert.equal(ch?.address, "https://app.test/webhooks/google-calendar");
    assert.equal(ch?.token, calendarWatchToken(key, ch?.id ?? ""));
    assert.equal((await connectionForPing(db, key, ch?.id ?? "", ch?.token ?? ""))?.id, ids.conn);
    assert.equal(await connectionForPing(db, key, ch?.id ?? "", "forged"), null);
    await settled();
    assert.deepEqual(await notes(ids.asha), []);
    const kept = await db
      .select()
      .from(schema.calendarMeeting)
      .where(eq(schema.calendarMeeting.connectionId, ids.conn));
    assert.equal(kept.length, 1);
  });

  it("runs for each guest who is a contact, opening a chat for one who never wrote", async () => {
    google.putEvent(meet("ev-new", { at: 26, guest: "asha@example.test", title: "Skin consultation" }));
    google.putEvent(meet("ev-ravi", { at: 27, guest: "ravi@example.test", title: "Follow-up" }));
    // A stranger and Relay's own booking event: nothing runs for either.
    google.putEvent(meet("ev-stranger", { at: 28, guest: "nobody@example.test" }));
    google.putEvent(meet("rb626b675f31", { at: 29, guest: "asha@example.test", title: "Relay booking" }));
    const r = await syncNow();
    assert.equal(r.started, 3);
    const asha = await until("Asha's note", async () =>
      (await notes(ids.asha)).length ? notes(ids.asha) : null,
    );
    // 26 hours after 06:00 UTC on Mon 4 Mar 2030 is 08:00 UTC on Tue 5 Mar: noon in Dubai.
    assert.deepEqual(asha, [
      "Booked: Skin consultation, Tue 5 Mar, 12:00 pm, https://meet.google.com/ev-new-abc",
    ]);
    const ravi = await until("Ravi's note", async () =>
      (await notes(ids.ravi)).length ? notes(ids.ravi) : null,
    );
    assert.match(ravi[0] ?? "", /^Booked: Follow-up/);
    const [chat] = await db
      .select()
      .from(schema.conversation)
      .where(eq(schema.conversation.contactId, ids.ravi));
    assert.equal(chat?.channelAccountId, ids.channel);
    assert.equal(chat?.status, "closed", "nobody needs to look until Ravi answers");
    const own = await db
      .select()
      .from(schema.calendarMeeting)
      .where(eq(schema.calendarMeeting.googleEventId, "rb626b675f31"));
    assert.equal(own.length, 0, "Relay's own bookings have their own reminders");
  });

  it("does nothing twice for the same change, and nothing for a move without a 'moved' automation", async () => {
    await syncNow();
    google.putEvent(meet("ev-new", { at: 50, guest: "asha@example.test", title: "Skin consultation" }));
    await syncNow();
    await settled();
    assert.equal((await notes(ids.asha)).length, 1);
  });

  it("runs once when a meeting is cancelled", async () => {
    google.putEvent({ id: "ev-new", status: "cancelled" });
    await syncNow();
    await until("the cancel note", async () =>
      (await notes(ids.asha)).includes("Cancelled: Skin consultation"),
    );
    google.putEvent({ id: "ev-new", status: "cancelled" });
    await syncNow();
    await settled();
    assert.equal((await notes(ids.asha)).filter((n) => n.startsWith("Cancelled")).length, 1);
  });

  it("starts 30 minutes before a meeting, once, and skips meetings without a Meet link", async () => {
    google.putEvent(meet("ev-soon", { at: 3, guest: "asha@example.test", title: "Quick call" }));
    google.putEvent(
      meet("ev-room", { at: 3.1, guest: "asha@example.test", meetLink: false, title: "Visit" }),
    );
    await syncNow();
    await settled();
    const before = (await notes(ids.asha)).length;
    // 2 h 40 min later: "Quick call" is 20 minutes away; "Visit" too, but it has no Meet link.
    clock = new Date(clock.getTime() + 160 * 60_000);
    assert.equal((await jobs.soon()).started, 2);
    await until("the reminder", async () => (await notes(ids.asha)).some((n) => n.startsWith("Starts at")));
    assert.equal((await jobs.soon()).started, 2, "the sweep asks again; Kairos starts nothing twice");
    await settled();
    const added = (await notes(ids.asha)).slice(before);
    assert.deepEqual(
      added.filter((n) => n.startsWith("Starts at")),
      ["Starts at 1:00 PM: https://meet.google.com/ev-soon-abc"],
    );
  });

  it("reads everything again when Google drops the sync token, without repeating anything", async () => {
    const count = (await notes(ids.asha)).length;
    google.state.expireSyncToken = true;
    const r = await syncNow();
    assert.equal(r.status, "synced");
    await settled();
    assert.deepEqual((await notes(ids.asha)).slice(count), []);
  });
});
