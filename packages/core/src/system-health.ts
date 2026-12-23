/*
 * How Relay itself is doing: the worker writes this every 15 s, /admin shows it. The number to watch is
 * how long the oldest job has waited: a queue can be long and fine, but a reply waiting 10 s is not.
 */

export type QueueHealth = {
  name: string;
  /** Ready to run, not picked up yet. */
  waiting: number;
  /** Running now. */
  working: number;
  /** Put off until later: a retry, or a number at its speed limit. */
  later: number;
  /** Gave up, in the last 7 days. */
  failed: number;
  /** How long the oldest waiting job has waited. 0 when none is. */
  oldestMs: number;
};

export type SystemHealth = {
  /** When the worker wrote this (ISO). */
  at: string;
  queues: QueueHealth[];
  /** One small question to the database, waiting for a free connection included. */
  databaseMs: number | null;
  /** Share of Redis memory in use; null without a limit. */
  redisMemory: number | null;
  /** How late the worker's own clock runs when it's busy. */
  busyMs: number;
};

export const systemHealthKey = "relay:system-health";
/** Older than this, the worker is taken to be down. */
export const SYSTEM_HEALTH_TTL_S = 60;
/** A reply or a customer's message waiting longer than this is a problem. */
export const SLOW_QUEUE_MS = 10_000;
/** The queues people wait on: a customer's message coming in, a reply going out. */
export const urgentQueues: readonly string[] = ["webhooks", "outbox"];
