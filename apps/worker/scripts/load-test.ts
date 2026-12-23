/*
 * How much can Relay take? Starts the real API, live-update service and worker on this computer, with a
 * fake Meta, and sends steady traffic: customer messages, outgoing messages with their receipts (shuffled,
 * some twice), and open browser tabs. Then it counts what was lost, doubled or wrong.
 *
 *   docker compose up -d        (Postgres and Redis on this computer)
 *   pnpm --filter @relay/worker load-test
 *   options: --in 100  customer messages a second     --seconds 30  how long to send
 *            --out 200 outgoing messages a second      --tabs 200    open browser tabs
 *            --numbers 4  WhatsApp numbers             --db-ms 2     delay to the database, both ways together
 *            --meta-ms 150  how long Meta takes to answer a send
 *            --kill-worker 1   kill the worker halfway and start it again (a message being sent at that
 *                              moment is marked failed, never sent twice)
 *            --restart-redis 1 restart the queues' Redis container halfway
 *
 * It can only run on this computer: every address below is fixed, .env is never read, and it works in a
 * database of its own ("relay_load", emptied at the start). Laptop numbers don't say what a server does;
 * they show what got faster or slower between two runs.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { createWriteStream, mkdirSync, readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { signMetaPayload } from "@relay/channels";
import { encryptSecret, newId, queues } from "@relay/core";
import { createDb, schema, sql } from "@relay/db";
import { Queue } from "bullmq";
import { Redis } from "ioredis";

const opt = (name: string, fallback: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const IN = opt("in", 100);
const OUT = opt("out", 200);
const SECONDS = opt("seconds", 30);
const TABS = opt("tabs", 200);
const NUMBERS = opt("numbers", 4);
const DB_MS = opt("db-ms", 2);
const META_MS = opt("meta-ms", 150);
const KILL_WORKER = opt("kill-worker", 0);
const RESTART_REDIS = opt("restart-redis", 0);
/** Customers writing in, and people being written to. */
const PEOPLE = 500;
const DRAIN_SECONDS = 90;

const PG = "postgres://relay:relay@127.0.0.1:5544";
const REDIS_URL = "redis://127.0.0.1:6390/9";
const PORTS = { api: 3401, realtime: 3403, worker: 3402, graph: 3499, db: 6543 };
const SECRET = "load-test-load-test-load-test-load-1";
const APP_SECRET = "load-test";
const KEY = Buffer.alloc(32, 7).toString("base64");

const root = fileURLToPath(new URL("../../..", import.meta.url));
const logs = `${tmpdir()}/relay-load-test`;
mkdirSync(logs, { recursive: true });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text: string) => console.log(`[load] ${text}`);

/* ------------------------------------------------------------------ the parts */

/** The network between the server and the database: every packet waits a little each way. */
function delayedDatabase() {
  const half = DB_MS / 2;
  return net
    .createServer((client) => {
      const upstream = net.connect(5544, "127.0.0.1");
      client.setNoDelay(true);
      upstream.setNoDelay(true);
      const pipe = (from: net.Socket, to: net.Socket) => {
        from.on("data", (data) => setTimeout(() => to.writable && to.write(data), half));
        from.on("close", () => setTimeout(() => to.destroy(), half));
        from.on("error", () => to.destroy());
      };
      pipe(client, upstream);
      pipe(upstream, client);
    })
    .listen(PORTS.db, "127.0.0.1");
}

const children: ChildProcess[] = [];
const restarted = new Set<string>();
function start(name: string, dir: string, file: string, extra: Record<string, string> = {}) {
  const child = spawn(process.execPath, ["--import", "tsx", file], {
    cwd: `${root}/${dir}`,
    // Only these settings, so nothing from .env (or this shell) can point it anywhere else.
    env: {
      PATH: process.env.PATH ?? "",
      NODE_ENV: "development",
      // Port 6543: the same database settings as behind Supabase's pooler.
      DATABASE_URL: `postgres://relay:relay@127.0.0.1:${PORTS.db}/relay_load`,
      REDIS_URL,
      HOST: "127.0.0.1",
      API_PORT: String(PORTS.api),
      REALTIME_PORT: String(PORTS.realtime),
      WORKER_PORT: String(PORTS.worker),
      WEB_URL: "http://localhost:3400",
      BETTER_AUTH_SECRET: SECRET,
      CHANNEL_SECRET_KEY: KEY,
      META_APP_SECRET: APP_SECRET,
      META_VERIFY_TOKEN: "load-test",
      META_GRAPH_URL: `http://127.0.0.1:${PORTS.graph}`,
      ...extra,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const log = createWriteStream(`${logs}/${name}.log`, { flags: restarted.has(name) ? "a" : "w" });
  restarted.add(name);
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  child.on("exit", (code) => code && say(`${name} stopped (${code}); see ${logs}/${name}.log`));
  children.push(child);
  return child;
}

async function ready(url: string) {
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(url).then(
        (r) => r.status < 500,
        () => false,
      )
    )
      return;
    await wait(200);
  }
  throw new Error(`${url} didn't start; see ${logs}`);
}

/* ------------------------------------------------------------------ data */

const T = Date.now().toString(36);
const ids = { org: `org_l${T}`, branch: `br_l${T}`, user: `usr_l${T}` };
const phoneIds = Array.from({ length: NUMBERS }, (_, i) => `77${i}`);
const person = (i: number) => `9190${String(i % PEOPLE).padStart(8, "0")}`;

async function prepare() {
  const admin = createDb(`${PG}/postgres`);
  await admin.sql.unsafe("set client_min_messages = error");
  await admin.sql.unsafe("drop database if exists relay_load with (force)");
  await admin.sql.unsafe("create database relay_load");
  await admin.sql.end();
  const { db, sql: pg } = createDb(`${PG}/relay_load`);
  const folder = `${root}/packages/db/migrations`;
  // One connection and one transaction per file, like the real migrations (temporary tables included).
  const one = await pg.reserve();
  for (const file of readdirSync(folder).sort()) {
    if (!file.endsWith(".sql")) continue;
    await one.unsafe("begin");
    for (const statement of readFileSync(`${folder}/${file}`, "utf8").split("--> statement-breakpoint"))
      if (statement.trim()) await one.unsafe(statement);
    await one.unsafe("commit");
  }
  one.release();
  await db.insert(schema.user).values({
    id: ids.user,
    name: "Load",
    email: "load@lumen.test",
    emailVerified: true,
    updatedAt: new Date(),
  });
  await db
    .insert(schema.organization)
    .values({ id: ids.org, name: "Load", slug: ids.org, createdAt: new Date() });
  await db.insert(schema.member).values({
    id: `mem_l${T}`,
    organizationId: ids.org,
    userId: ids.user,
    role: "owner",
    createdAt: new Date(),
  });
  await db
    .insert(schema.branch)
    .values({ id: ids.branch, organizationId: ids.org, name: "Main", slug: "main" });
  await db.insert(schema.channelAccount).values(
    phoneIds.map((externalId, i) => ({
      id: `ch_l${T}_${i}`,
      organizationId: ids.org,
      type: "whatsapp" as const,
      provider: "meta",
      externalId,
      displayName: `Number ${i + 1}`,
      credentials: encryptSecret({ accessToken: "t" }, KEY),
      branchId: ids.branch,
    })),
  );
  await db.insert(schema.session).values({
    id: `ses_l${T}`,
    token: `load${T}`,
    userId: ids.user,
    activeOrganizationId: ids.org,
    expiresAt: new Date(Date.now() + 3_600_000),
    updatedAt: new Date(),
  });
  // The people we write to: they wrote within the day, so any message may be sent.
  const like = sql.raw(`'${T}_' || g`);
  await db.execute(sql`insert into contact (id, organization_id, branch_id, name)
    select 'ct_' || ${like}, ${ids.org}, ${ids.branch}, 'Person ' || g from generate_series(1, ${PEOPLE}::int) g`);
  await db.execute(sql`insert into contact_identity (id, organization_id, contact_id, branch_id, channel_type, scope, external_id, phone)
    select 'ci_' || ${like}, ${ids.org}, 'ct_' || ${like}, ${ids.branch}, 'whatsapp', 'load', 'out' || g, '9170' || lpad(g::text, 8, '0')
    from generate_series(1, ${PEOPLE}::int) g`);
  await db.execute(sql`insert into conversation (id, organization_id, branch_id, channel_account_id, contact_id, contact_identity_id, window_expires_at)
    select 'cv_' || ${like}, ${ids.org}, ${ids.branch}, ${`ch_l${T}_`} || (g % ${NUMBERS}::int), 'ct_' || ${like}, 'ci_' || ${like}, now() + interval '1 day'
    from generate_series(1, ${PEOPLE}::int) g`);
  return { db, pg };
}

/* ------------------------------------------------------------------ browser tabs */

type Seen = { at: number; conversationId: string };
/** What the first tab heard, to time messages from Meta to the screen. */
const heard: Seen[] = [];
let tabsOpen = 0;
let tabBytes = 0;
const agent = new http.Agent({ keepAlive: true, maxSockets: Number.POSITIVE_INFINITY });

function openTab(first: boolean) {
  const signature = createHmac("sha256", SECRET).update(`load${T}`).digest("base64");
  const cookie = `better-auth.session_token=${encodeURIComponent(`load${T}.${signature}`)}`;
  return new Promise<void>((resolve, reject) => {
    const req = http.get(
      {
        host: "127.0.0.1",
        port: PORTS.realtime,
        path: `/api/events?branch=${ids.branch}`,
        headers: { cookie },
        agent,
      },
      (res) => {
        if (res.statusCode !== 200) return reject(new Error(`a tab was refused (${res.statusCode})`));
        tabsOpen++;
        resolve();
        let rest = "";
        // Only the first tab is read closely; for the rest it's enough that the data arrives.
        if (first) res.setEncoding("utf8");
        res.on("data", (chunk: string | Buffer) => {
          tabBytes += chunk.length;
          if (!first) return;
          rest += chunk;
          const parts = rest.split("\n\n");
          rest = parts.pop() ?? "";
          for (const part of parts) {
            const data = /^data: (.*)$/m.exec(part)?.[1];
            if (!data) continue;
            const event = JSON.parse(data) as { type?: string; conversationId?: string };
            if (event.type === "conversation.updated" && event.conversationId)
              heard.push({ at: Date.now(), conversationId: event.conversationId });
          }
        });
        res.on("close", () => tabsOpen--);
      },
    );
    req.on("error", reject);
  });
}

/* ------------------------------------------------------------------ traffic */

/** Calls `fire` at a fixed rate whatever the answers take, the way Meta keeps sending. */
async function steady(perSecond: number, seconds: number, fire: (i: number) => void) {
  const started = Date.now();
  const total = perSecond * seconds;
  let sent = 0;
  while (sent < total) {
    const due = Math.min(total, Math.floor(((Date.now() - started) / 1000) * perSecond));
    while (sent < due) fire(sent++);
    await wait(5);
  }
  return total;
}

const percentile = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length
    ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0)
    : null;
};

async function main() {
  say(
    `${IN} customer messages and ${OUT} sends a second for ${SECONDS} s, ${TABS} tabs, ${NUMBERS} numbers, database ${DB_MS} ms away`,
  );
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  await redis.flushdb();
  const { db, pg } = await prepare();
  const proxy = delayedDatabase();
  start("graph", "apps/worker", "scripts/fake-graph.ts", {
    FAKE_PORT: String(PORTS.graph),
    FAKE_SEND_MS: String(META_MS),
    FAKE_SHUFFLE: "1",
    FAKE_WEBHOOK_TARGET: `http://127.0.0.1:${PORTS.api}/webhooks/meta`,
  });
  start("api", "apps/api", "src/index.ts");
  start("realtime", "apps/api", "src/realtime.ts");
  let worker = start("worker", "apps/worker", "src/index.ts");
  await Promise.all([
    ready(`http://127.0.0.1:${PORTS.api}/health`),
    ready(`http://127.0.0.1:${PORTS.realtime}/health`),
    ready(`http://127.0.0.1:${PORTS.worker}`),
    ready(`http://127.0.0.1:${PORTS.graph}/_stats`),
  ]);
  for (let i = 0; i < TABS; i += 50)
    await Promise.all(Array.from({ length: Math.min(50, TABS - i) }, (_, k) => openTab(i + k === 0)));
  say(`${tabsOpen} tabs open; sending`);

  const arrived = new Map<string, number>();
  const answers: number[] = [];
  let refused = 0;
  const pending = new Set<Promise<unknown>>();
  const track = (p: Promise<unknown>) => {
    pending.add(p);
    void p.finally(() => pending.delete(p));
  };
  const outbox = new Queue(queues.outbox, { connection: redis });
  const started = Date.now();
  if (KILL_WORKER)
    setTimeout(() => {
      worker.kill("SIGKILL");
      say("worker killed");
      setTimeout(() => {
        worker = start("worker", "apps/worker", "src/index.ts");
      }, 1000);
    }, SECONDS * 500);
  if (RESTART_REDIS)
    setTimeout(() => {
      say("redis restarting");
      execFile("docker", ["restart", "-t", "1", "relay-redis-1"], () => say("redis is back"));
    }, SECONDS * 500);

  await Promise.all([
    steady(IN, SECONDS, (i) => {
      const id = `wamid.in${T}_${i}`;
      const from = person(i);
      const body = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "load",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: phoneIds[(i % PEOPLE) % NUMBERS], display_phone_number: "1" },
                  contacts: [{ wa_id: from, profile: { name: `Customer ${i % PEOPLE}` } }],
                  messages: [
                    {
                      from,
                      id,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: "text",
                      text: { body: `Hello ${i}` },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const at = Date.now();
      arrived.set(id, at);
      track(
        fetch(`http://127.0.0.1:${PORTS.api}/webhooks/meta`, {
          method: "POST",
          body,
          headers: { "x-hub-signature-256": signMetaPayload(body, APP_SECRET) },
        }).then(
          (r) => {
            answers.push(Date.now() - at);
            if (r.status !== 200) refused++;
          },
          () => refused++,
        ),
      );
    }),
    // What the API does when someone presses Send: store the message, then queue it.
    steady(OUT, SECONDS, (i) => {
      const g = (i % PEOPLE) + 1;
      const id = newId("message");
      track(
        db
          .insert(schema.message)
          .values({
            id,
            organizationId: ids.org,
            conversationId: `cv_${T}_${g}`,
            channelAccountId: `ch_l${T}_${g % NUMBERS}`,
            direction: "outbound",
            senderType: "user",
            type: "text",
            content: { type: "text", text: `Reply ${i}` },
            status: "queued",
            sentAt: new Date(),
          })
          .then(() =>
            outbox.add(
              "send",
              { messageId: id },
              {
                jobId: id,
                attempts: 6,
                backoff: { type: "exponential", delay: 3_000 },
                removeOnComplete: true,
              },
            ),
          ),
      );
    }),
  ]);
  await Promise.all(pending);
  const sentFor = (Date.now() - started) / 1000;
  const health = await fetch(`http://127.0.0.1:${PORTS.worker}`)
    .then((r) => r.json() as Promise<Record<string, unknown>>)
    .catch(() => null);

  // Everything sent; now wait until it's all worked through, or stop moving.
  type Row = { saved: number; read: number; out: number; open: number };
  const progress = async () => {
    const [row] = await db.execute<Row>(sql`select
      (select count(*)::int from message where direction = 'inbound') as saved,
      (select count(*)::int from message where direction = 'outbound' and status = 'read') as read,
      (select count(*)::int from message where direction = 'outbound') as out,
      (select count(*)::int from webhook_event where processed_at is null) as open`);
    return row as Row;
  };
  const atEnd = await progress();
  let last = atEnd;
  const drain = Date.now();
  while (Date.now() - drain < DRAIN_SECONDS * 1000) {
    if (last.saved >= arrived.size && last.read >= last.out && !last.open) break;
    await wait(1000);
    last = await progress();
  }
  const total = (Date.now() - started) / 1000;
  await wait(1500); // late live updates and repeated receipts

  const stats = (await (await fetch(`http://127.0.0.1:${PORTS.graph}/_stats`)).json()) as Record<
    string,
    number
  >;
  const inbound = await db.execute<{ external_id: string; conversation_id: string; n: number }>(sql`
    select external_id, min(conversation_id) as conversation_id, count(*)::int as n
    from message where direction = 'inbound' group by external_id`);
  const statuses = await db.execute<{ status: string; n: number }>(sql`
    select status::text, count(*)::int as n from message where direction = 'outbound' group by 1`);
  const previews = await db.execute<{ n: number }>(sql`
    select count(*)::int as n from conversation c
    join lateral (select content ->> 'text' as text, sent_at from message m where m.conversation_id = c.id
      and m.direction = 'inbound' order by m.sent_at desc limit 1) m on true
    where c.last_message_at <> m.sent_at`);
  const events = await db.execute<{ kind: string; ms: number }>(sql`
    select case when payload::text like '%"statuses"%' then 'receipt' else 'message' end as kind,
      extract(epoch from processed_at - received_at)::float8 * 1000 as ms
    from webhook_event where processed_at is not null`);

  // From Meta's webhook to the open tab: the first update of that chat after the message came in.
  const byChat = new Map<string, number[]>();
  for (const h of heard) byChat.set(h.conversationId, [...(byChat.get(h.conversationId) ?? []), h.at]);
  const toScreen: number[] = [];
  let unseen = 0;
  for (const m of inbound) {
    const at = arrived.get(m.external_id);
    if (!at) continue;
    const first = byChat.get(m.conversation_id)?.find((t) => t >= at);
    if (first === undefined) unseen++;
    else toScreen.push(first - at);
  }
  const took = (kind: string, p: number) =>
    percentile(
      events.filter((e) => e.kind === kind).map((e) => Number(e.ms)),
      p,
    );
  const read = statuses.find((s) => s.status === "read")?.n ?? 0;
  const out = statuses.reduce((n, s) => n + s.n, 0);

  const report = {
    asked: { customerMessagesPerSecond: IN, sendsPerSecond: OUT, seconds: SECONDS, tabs: TABS },
    keptUp: {
      secondsSending: Math.round(sentFor),
      secondsUntilAllDone: Math.round(total),
      customerMessagesBehindAtTheEnd: arrived.size - atEnd.saved,
      receiptsBehindAtTheEnd: atEnd.out - atEnd.read,
    },
    delaysMs: {
      answerToMeta: { p50: percentile(answers, 0.5), p99: percentile(answers, 0.99) },
      messageSaved: { p50: took("message", 0.5), p95: took("message", 0.95) },
      messageOnScreen: { p50: percentile(toScreen, 0.5), p95: percentile(toScreen, 0.95) },
      receiptSaved: { p50: took("receipt", 0.5), p95: took("receipt", 0.95) },
    },
    mustBeZero: {
      webhooksRefused: refused,
      messagesLost: arrived.size - inbound.length,
      messagesTwice: inbound.filter((m) => m.n > 1).length,
      sentTwice: stats.duplicates ?? 0,
      notSentOrWrongTick: out - read,
      neverOnScreen: unseen,
      wrongNewestMessage: previews[0]?.n ?? 0,
      tabsDropped: TABS - tabsOpen,
    },
    statuses: Object.fromEntries(statuses.map((s) => [s.status, s.n])),
    busiestSecondOfOneNumber: stats.peakPerSecond,
    megabytesToTabs: Math.round(tabBytes / 1e6),
    worker: (health as { system?: unknown } | null)?.system ?? null,
  };
  console.log(JSON.stringify(report, null, 2));
  const wrong = Object.values(report.mustBeZero).some((n) => n !== 0);
  say(wrong ? "FAILED: something was lost, doubled or wrong" : "nothing lost, doubled or wrong");

  agent.destroy();
  await outbox.close();
  redis.disconnect();
  await pg.end();
  proxy.close();
  return wrong ? 1 : 0;
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(err);
} finally {
  for (const child of children) child.kill("SIGKILL");
}
process.exit(code);
