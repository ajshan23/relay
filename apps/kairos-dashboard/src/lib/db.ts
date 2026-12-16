import { createKairos, type Kairos } from "@relay/kairos";
import postgres, { type Sql } from "postgres";
import { requireSignIn } from "./auth";

/*
 * One read-mostly connection pool for the dashboard. Queries run with a statement timeout so a heavy
 * page can never hold the database. Actions (cancel, retry) go through the Kairos client.
 */
type Globals = { kairosDashSql?: Sql; kairosDashClient?: Kairos };
const g = globalThis as Globals;

export const schemaName = process.env.KAIROS_SCHEMA ?? "kairos";
if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schemaName)) throw new Error("KAIROS_SCHEMA must be a plain identifier");
/** The quoted schema, safe to put in SQL. */
export const S = `"${schemaName}"`;

export function db(): Sql {
  if (!g.kairosDashSql) {
    const url = process.env.KAIROS_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!url) throw new Error("Set KAIROS_DATABASE_URL (or DATABASE_URL) for the Kairos dashboard");
    g.kairosDashSql = postgres(url, {
      max: 4,
      prepare: !/:6543(\/|$)/.test(url),
      // One query at a time per connection through the pooler (pipelined queries can lose their answers).
      ...(/:6543(\/|$)/.test(url) ? { max_pipeline: 1 } : {}),
      onnotice: () => {},
      connection: { application_name: "kairos-dashboard" },
    });
  }
  return g.kairosDashSql;
}

export function kairos(): Kairos {
  if (!g.kairosDashClient)
    g.kairosDashClient = createKairos({ sql: db(), schema: schemaName, log: () => {} });
  return g.kairosDashClient;
}

/** Runs a query; a missing schema (Kairos never migrated here) reads as empty instead of crashing. */
export async function q<T>(text: string, params: unknown[] = []): Promise<T[]> {
  // Every page reads through here, so this is the one gate that covers them all: a layout check alone
  // can be skipped with crafted RSC router-state headers, which render a page without its layout.
  await requireSignIn();
  try {
    // A statement timeout per query, so a heavy page can never hold the database. Set inside the
    // transaction because poolers (Supabase, Neon) ignore it as a connection setting.
    return (await db().begin(async (tx) => {
      await tx.unsafe("set local statement_timeout = 8000");
      return tx.unsafe(text, params as never[]);
    })) as unknown as T[];
  } catch (err) {
    if ((err as { code?: string }).code === "3F000" || (err as { code?: string }).code === "42P01") return [];
    throw err;
  }
}
