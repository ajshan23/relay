/*
 * How far away is the database? Asks it "select 1" 300 times and prints how long the answers took. Reads
 * nothing and changes nothing, so it's safe on the live server:
 *   pnpm --filter @relay/worker db:latency
 */
import { createDb, sql } from "@relay/db";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
const { db, sql: pg } = createDb(url);

const times: number[] = [];
for (let i = 0; i < 310; i++) {
  const started = performance.now();
  await db.execute(sql`select 1`);
  // The first few open the connection.
  if (i >= 10) times.push(performance.now() - started);
}
times.sort((a, b) => a - b);
const at = (p: number) => `${times[Math.floor(times.length * p)]?.toFixed(1)} ms`;
console.log(`one question to the database: usually ${at(0.5)}, slow ones ${at(0.95)}, slowest ${at(0.99)}`);
await pg.end();
