import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema/index";

export type Db = ReturnType<typeof createDb>["db"];

/**
 * Whether a URL goes through a transaction-mode pooler (Supabase's port 6543, or a "pgbouncer=true"
 * URL), where one session's prepared statements can land on another connection: those are turned off.
 */
export function isTransactionPooler(url: string): boolean {
  return /:6543(\/|$)/.test(url) || /[?&]pgbouncer=true/.test(url);
}

export type DbOptions = {
  /** Most connections at once. Default 10. All of Relay shares what Supabase's pooler has (about 15 on the smallest size). */
  max?: number;
  /**
   * Seconds a query may wait for a connection and then run before it fails (the API, so a request
   * answers with an error instead of hanging). Unset: no limit (the worker's long jobs).
   */
  queryTimeout?: number;
};

export function createDb(url: string, opts: DbOptions = {}) {
  const pooler = isTransactionPooler(url);
  const sql = postgres(url, {
    max: opts.max ?? 10,
    prepare: !pooler,
    // No pipelining through a transaction pooler: several queries sent back to back on one connection can be
    // routed to different database connections there, and the answers never come. On 2026-11-28 pages that
    // ask many things at once (Today, Plan & usage) hung until the time limit. One query at a time per
    // connection; the rest wait for a free one.
    ...(pooler ? { max_pipeline: 1 } : {}),
    // Close connections idle for 20 s and check live ones every 30 s. The network to the pooler drops
    // long-idle connections without a word, and a query sent on one waits for ever: on 2026-11-28 the
    // live API stopped answering anything that touched the database after a few quiet hours.
    idle_timeout: 20,
    keep_alive: 30,
    connect_timeout: 10,
    ...(opts.queryTimeout ? { query_timeout: opts.queryTimeout, queue_timeout: opts.queryTimeout } : {}),
  });
  const db = drizzle(sql, { schema });
  return { db, sql };
}
