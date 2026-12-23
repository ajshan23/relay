import { monitorEventLoopDelay } from "node:perf_hooks";
import {
  type QueueHealth,
  SLOW_QUEUE_MS,
  SYSTEM_HEALTH_TTL_S,
  type SystemHealth,
  systemHealthKey,
  urgentQueues,
} from "@relay/core";
import { type createDb, sql } from "@relay/db";
import { reportProblem } from "@relay/errors";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import { redisMemory } from "./requeue";

type Db = ReturnType<typeof createDb>["db"];

const EVERY_MS = 15_000;
/** The same warning at most this often. */
const WARN_EVERY_MS = 60_000;

export async function queueHealth(queue: Queue): Promise<QueueHealth> {
  const [counts, [oldest]] = await Promise.all([
    queue.getJobCounts("waiting", "active", "delayed", "failed"),
    // Oldest first.
    queue.getJobs(["waiting"], 0, 0, true),
  ]);
  return {
    name: queue.name,
    waiting: counts.waiting ?? 0,
    working: counts.active ?? 0,
    later: counts.delayed ?? 0,
    failed: counts.failed ?? 0,
    oldestMs: oldest ? Math.max(0, Date.now() - oldest.timestamp) : 0,
  };
}

/**
 * Measures the queues, the database and this process every 15 s, keeps the result in Redis for /admin,
 * and warns in the log when customers' messages or replies wait too long.
 */
export function createSystemHealth({ db, redis, queues }: { db: Db; redis: Redis; queues: Queue[] }) {
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let latest: SystemHealth | null = null;
  let warnedAt = 0;
  let running = false;

  async function measure(): Promise<SystemHealth> {
    const database = async () => {
      const started = performance.now();
      await db.execute(sql`select 1`);
      return Math.round(performance.now() - started);
    };
    const [list, databaseMs, memory] = await Promise.all([
      Promise.all(queues.map(queueHealth)),
      Promise.race([
        database().catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000).unref()),
      ]),
      redisMemory(redis),
    ]);
    // The timer itself adds its 20 ms.
    const busyMs = Math.max(0, Math.round(loop.percentile(99) / 1e6) - 20);
    loop.reset();
    latest = {
      at: new Date().toISOString(),
      queues: list,
      databaseMs,
      redisMemory: memory.ratio === null ? null : Math.round(memory.ratio * 100) / 100,
      busyMs,
    };
    return latest;
  }

  async function run() {
    // A slow database must not pile these up.
    if (running) return;
    running = true;
    try {
      const health = await measure();
      await redis.set(systemHealthKey, JSON.stringify(health), "EX", SYSTEM_HEALTH_TTL_S);
      const slow = health.queues.filter((q) => urgentQueues.includes(q.name) && q.oldestMs > SLOW_QUEUE_MS);
      if (slow.length && Date.now() - warnedAt > WARN_EVERY_MS) {
        warnedAt = Date.now();
        reportProblem(
          `messages are waiting: ${slow.map((q) => `${q.name} ${q.waiting} (oldest ${Math.round(q.oldestMs / 1000)} s)`).join(", ")}; database ${health.databaseMs ?? "no answer"} ms`,
          { area: "queues", group: "messages are waiting" },
        );
      }
    } catch (err) {
      console.warn("system health", (err as Error).message);
    } finally {
      running = false;
    }
  }

  return {
    measure,
    latest: () => latest,
    start() {
      void run();
      const timer = setInterval(() => void run(), EVERY_MS);
      return () => {
        clearInterval(timer);
        loop.disable();
      };
    },
  };
}
