import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

/* What the worker reports about its queues (maintenance/system-health.ts), on local Postgres and Redis. */

process.env.DATABASE_URL ??= "postgres://relay:relay@localhost:5544/relay_drill";
process.env.REDIS_URL ??= "redis://localhost:6390";
process.env.BETTER_AUTH_SECRET ??= "test-secret-test-secret-test-secret-123";

const { createDb } = await import("@relay/db");
const { Queue, Worker } = await import("bullmq");
const { Redis } = await import("ioredis");
const { createSystemHealth, queueHealth } = await import("../src/maintenance/system-health");

const URL = process.env.AUTOMATION_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
const { db, sql: pg } = createDb(URL);
const redis = new Redis(process.env.TEST_REDIS_URL ?? "redis://localhost:6390", {
  maxRetriesPerRequest: null,
});
const queue = new Queue("outbox", { connection: redis, prefix: `health${Date.now()}` });

after(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  redis.disconnect();
  await pg.end();
});

describe("system health", () => {
  it("counts a queue's jobs and times the oldest one", async () => {
    assert.deepEqual(await queueHealth(queue), {
      name: "outbox",
      waiting: 0,
      working: 0,
      later: 0,
      failed: 0,
      oldestMs: 0,
    });
    await queue.add("send", {}, { timestamp: Date.now() - 45_000 });
    await queue.add("send", {}, { timestamp: Date.now() - 5_000 });
    await queue.add("send", {}, { delay: 60_000 });
    const h = await queueHealth(queue);
    assert.equal(h.waiting, 2);
    assert.equal(h.later, 1);
    assert.ok(h.oldestMs >= 45_000 && h.oldestMs < 50_000, `oldest ${h.oldestMs}`);
  });

  it("measures the database and Redis too", async () => {
    const health = await createSystemHealth({ db, redis, queues: [queue] }).measure();
    assert.equal(health.queues.length, 1);
    assert.ok(health.databaseMs !== null && health.databaseMs < 5_000);
    assert.ok(Date.now() - new Date(health.at).getTime() < 5_000);
  });

  it("shows a failed job", async () => {
    await queue.obliterate({ force: true });
    const worker = new Worker("outbox", () => Promise.reject(new Error("no")), {
      connection: redis,
      prefix: queue.opts.prefix,
    });
    await queue.add("send", {});
    await new Promise((resolve) => worker.once("failed", resolve));
    await worker.close();
    assert.equal((await queueHealth(queue)).failed, 1);
  });
});
