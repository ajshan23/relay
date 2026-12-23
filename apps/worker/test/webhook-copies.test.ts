import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

/* Deleting old raw webhook copies (maintenance/webhook-copies.ts), on the local drill database. */

process.env.DATABASE_URL ??= "postgres://relay:relay@localhost:5544/relay_drill";
process.env.REDIS_URL ??= "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";

const { idAt, newId } = await import("@relay/core");
const { createDb, schema, sql } = await import("@relay/db");
const { createWebhookCopySweep } = await import("../src/maintenance/webhook-copies");

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(URL);
const T = Date.now().toString(36);
const DAY = 24 * 60 * 60_000;
// Long ago, so real rows in this database are never old enough to be touched.
const NOW = new Date("2020-06-30T03:50:00Z");

/** A stored webhook that came in `days` before NOW. */
const copy = (name: string, days: number, over: Record<string, unknown> = {}) => {
  const receivedAt = new Date(NOW.getTime() - days * DAY);
  return {
    id: `${idAt("webhookEvent", receivedAt)}${name.padStart(16, "0")}`,
    provider: "meta",
    dedupeKey: `${T}-${name}`,
    payload: { name },
    receivedAt,
    processedAt: receivedAt,
    ...over,
  };
};
const left = async () =>
  (
    await db.execute<{ name: string }>(
      sql`select payload ->> 'name' as name from webhook_event where dedupe_key like ${`${T}-%`} order by id`,
    )
  ).map((r) => r.name);

before(async () => {
  await db.execute(sql`delete from webhook_event where received_at < '2020-12-31'`);
});
after(async () => {
  await db.execute(sql`delete from webhook_event where dedupe_key like ${`${T}-%`}`);
  await pg.end();
});

describe("old webhook copies", () => {
  it("are deleted after 30 days, but never one that wasn't worked through", async () => {
    await db
      .insert(schema.webhookEvent)
      .values([
        copy("old1", 200),
        copy("old2", 31),
        copy("failed", 90, { processedAt: null, error: "no", attempts: 6 }),
        copy("elsewhere", 60, { unrouted: true }),
        copy("almost", 29.9),
        copy("new", 0),
      ]);
    const sweep = createWebhookCopySweep({ db });
    assert.deepEqual(await sweep({ now: NOW }), { deleted: 3 });
    assert.deepEqual(await left(), ["failed", "almost", "new"]);
    assert.deepEqual(await sweep({ now: NOW }), { deleted: 0 });
  });

  it("go a group at a time, up to a night's worth, and carry on the next night", async () => {
    await db
      .insert(schema.webhookEvent)
      .values(Array.from({ length: 95 }, (_, i) => copy(`many${i}`, 100 - i / 10)));
    const sweep = createWebhookCopySweep({ db });
    assert.deepEqual(await sweep({ now: NOW, group: 10, most: 35 }), { deleted: 35 });
    // The oldest went first (the failed one is older than none of them and stays).
    assert.ok(!(await left()).includes("many34"));
    assert.ok((await left()).includes("many35"));
    assert.deepEqual(await sweep({ now: NOW, group: 10, most: 1000 }), { deleted: 60 });
    assert.deepEqual(await left(), ["failed", "almost", "new"]);
  });

  it("are found by ids that sort by time", () => {
    const now = Date.now();
    assert.ok(newId("webhookEvent") >= idAt("webhookEvent", new Date(now)));
    assert.ok(newId("webhookEvent") < idAt("webhookEvent", new Date(now + 5000)));
  });
});
