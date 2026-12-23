import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/* Preparing a broadcast's messages in groups (broadcasts/engine.ts), on the local drill database. */

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
process.env.DATABASE_URL = URL;
process.env.REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";
process.env.CHANNEL_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");

const { createDb, eq, schema, sql } = await import("@relay/db");
const { createBroadcastEngine } = await import("../src/broadcasts/engine");

const { db, sql: pg } = createDb(URL);
const T = Date.now().toString(36);
const org = `org_b${T}`;
const branch = `br_b${T}`;
const channel = `ch_b${T}`;
const template = `tpl_b${T}`;

type Job = { data: { messageId: string }; opts: { jobId: string; delay: number } };
const jobs: Job[] = [];
const engine = createBroadcastEngine({
  db,
  redis: { get: async () => null, set: async () => "OK" } as never,
  outbox: { addBulk: async (list: Job[]) => jobs.push(...list) } as never,
  email: { webUrl: "http://localhost:3200", secret: "x".repeat(40) },
});

/** People 1-450: 1-200 wrote before, 201-300 are known but have no chat on this number, the rest are new. */
const PEOPLE = 450;
const person = (n: number) => `ct_b${T}_${n}`;

async function broadcast(id: string, people: number) {
  const [row] = await db
    .insert(schema.broadcast)
    .values({
      id,
      organizationId: org,
      branchId: branch,
      name: "Sale",
      channelType: "whatsapp",
      channelAccountId: channel,
      content: {
        kind: "template",
        templateId: template,
        values: { name: { source: "field", key: "first_name" } },
      } as never,
      audience: { listIds: [], excludeListIds: [] },
      schedule: { startAt: null, timezone: "UTC", window: null, perDay: 100_000, endBy: null } as never,
      status: "sending",
    })
    .returning();
  await db.execute(sql`
    insert into broadcast_recipient (id, broadcast_id, contact_id, address, status)
    select ${id} || '_' || g, ${id}, ${`ct_b${T}_`} || g, '9180' || lpad(g::text, 8, '0'), 'pending'
    from generate_series(1, ${people}::int) g`);
  assert.ok(row);
  return row;
}
const recipients = (id: string) =>
  db.select().from(schema.broadcastRecipient).where(eq(schema.broadcastRecipient.broadcastId, id));

before(async () => {
  await db.insert(schema.organization).values({ id: org, name: "Lumen", slug: org, createdAt: new Date() });
  await db.insert(schema.branch).values({ id: branch, organizationId: org, name: "Main", slug: "main" });
  await db.insert(schema.channelAccount).values({
    id: channel,
    organizationId: org,
    type: "whatsapp",
    provider: "meta",
    externalId: `pnb${T}`,
    displayName: "Lumen",
    credentials: "x",
    providerMeta: { wabaId: "waba1", messagingLimit: -1, throughput: "HIGH" },
    branchId: branch,
  });
  await db.insert(schema.messageTemplate).values({
    id: template,
    organizationId: org,
    name: "Sale",
    slug: "sale",
    purpose: "marketing",
    content: { header: null, body: "Hello {{name}}", footer: null, buttons: [] },
    variables: [{ name: "name", example: "Asha" }],
  });
  const id = sql.raw(`'_b${T}_' || g`);
  await db.execute(sql`insert into contact (id, organization_id, branch_id, name)
    select 'ct' || ${id}, ${org}, ${branch}, case when g = 7 then null else 'Asha ' || g end
    from generate_series(1, ${PEOPLE}::int) g`);
  await db.execute(sql`insert into contact_identity (id, organization_id, contact_id, branch_id, channel_type, scope, external_id, phone)
    select 'ci' || ${id}, ${org}, 'ct' || ${id}, ${branch}, 'whatsapp', 'waba1', '9180' || lpad(g::text, 8, '0'), '9180' || lpad(g::text, 8, '0')
    from generate_series(1, 300) g`);
  await db.execute(sql`insert into conversation (id, organization_id, branch_id, channel_account_id, contact_id, contact_identity_id)
    select 'cv' || ${id}, ${org}, ${branch}, ${channel}, 'ct' || ${id}, 'ci' || ${id} from generate_series(1, 200) g`);
  // Person 5 opted out.
  await db.insert(schema.contactOptOut).values({
    id: `oo_b${T}`,
    organizationId: org,
    contactId: person(5),
    channelAccountId: channel,
    source: "reply",
  });
});
after(async () => {
  await db.delete(schema.organization).where(eq(schema.organization.id, org));
  await pg.end();
});

describe("preparing a broadcast", () => {
  it("writes one message and one job per person, making chats only where there are none", async () => {
    const bc = await broadcast(`bc_b${T}_1`, PEOPLE);
    const [account] = await db
      .select()
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, channel));
    assert.ok(account);
    const queued = await engine.dispatch(bc, account);
    assert.equal(queued, PEOPLE - 2);
    assert.equal(jobs.length, PEOPLE - 2);
    assert.equal(new Set(jobs.map((j) => j.opts.jobId)).size, PEOPLE - 2);

    const rows = await recipients(bc.id);
    const reasons = Object.fromEntries(
      rows.filter((r) => r.status === "skipped").map((r) => [r.contactId, r.skipReason]),
    );
    assert.deepEqual(reasons, { [person(5)]: "opted_out", [person(7)]: "missing_value" });

    // Every message is in its own person's chat, with their own name.
    const wrong = await db.execute<{ n: number; chats: number }>(sql`
      select count(*) filter (where c.contact_id <> r.contact_id or m.status <> 'queued'
          or m.content ->> 'body' is distinct from 'Hello Asha')::int as n,
        count(distinct m.conversation_id)::int as chats
      from broadcast_recipient r join message m on m.id = r.message_id
      join conversation c on c.id = m.conversation_id where r.broadcast_id = ${bc.id}`);
    assert.deepEqual(wrong[0], { n: 0, chats: PEOPLE - 2 });

    // Chats made for it are quiet; nobody got a second one.
    const [chats] = await db.execute<{ total: number; closed: number }>(sql`
      select count(*)::int as total, count(*) filter (where status = 'closed')::int as closed
      from conversation where channel_account_id = ${channel}`);
    assert.deepEqual(chats, { total: PEOPLE, closed: PEOPLE - 200 });

    // Spread at the number's speed (85% of 900 a second), in order.
    const delays = jobs.map((j) => j.opts.delay);
    assert.deepEqual(
      delays,
      [...delays].sort((a, b) => a - b),
    );
    assert.ok((delays.at(-1) ?? 0) > 500 && (delays.at(-1) ?? 0) < 700);
  });

  it("claims nobody twice when two workers prepare it together", async () => {
    jobs.length = 0;
    const bc = await broadcast(`bc_b${T}_2`, 300);
    const [account] = await db
      .select()
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, channel));
    assert.ok(account);
    const [a, b] = await Promise.all([engine.dispatch(bc, account), engine.dispatch(bc, account)]);
    const [{ n } = { n: 0 }] = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from message where broadcast_id = ${bc.id}`,
    );
    assert.equal(a + b, n);
    assert.equal(jobs.length, n);
    assert.ok((await recipients(bc.id)).every((r) => r.status !== "pending"));
  });
});
