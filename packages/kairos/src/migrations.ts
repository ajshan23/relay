import type { Sql } from "postgres";
import { lockKey, quoteSchema } from "./sql";

/*
 * Kairos owns one Postgres schema (default "kairos") and migrates it itself, so it works the same in
 * any app. Migrations are append-only: never edit one that has shipped, add the next number.
 *
 * Tables, in one line each:
 *   run     — one row per run, kept after it finishes (until retention removes it)
 *   wakeup  — narrow and hot: exactly one row per live run; claiming, sleeping and waking happen here
 *   step    — the run's step log, replayed to resume it
 *   wait    — a run waiting for an event (open → matched | timed_out | cancelled)
 *   event   — published events, for late waits (lookback) and the dashboard
 *   worker  — processes running workflows, with heartbeats and counters
 */

const S = "__S__";

const migrations: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
create table ${S}.run (
  id text primary key,
  tenant_id text not null,
  workflow text not null,
  version int not null,
  serial_key text,
  status text not null check (status in ('queued','running','sleeping','waiting','completed','failed','cancelled')),
  input jsonb,
  output jsonb,
  error jsonb,
  idempotency_key text,
  labels jsonb not null default '{}'::jsonb,
  priority smallint not null default 0,
  claims int not null default 0,
  claim_losses int not null default 0,
  cancel_requested_at timestamptz,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index run_idempotency_uq on ${S}.run (tenant_id, workflow, idempotency_key) where idempotency_key is not null;
create index run_status_idx on ${S}.run (status, created_at desc);
create index run_tenant_idx on ${S}.run (tenant_id, created_at desc);
create index run_workflow_idx on ${S}.run (workflow, created_at desc);
create index run_serial_idx on ${S}.run (serial_key, created_at desc) where serial_key is not null;
create index run_finished_idx on ${S}.run (finished_at) where finished_at is not null;
create index run_labels_idx on ${S}.run using gin (labels jsonb_path_ops);

create table ${S}.wakeup (
  run_id text primary key references ${S}.run(id) on delete cascade,
  tenant_id text not null,
  workflow text not null,
  version int not null,
  serial_key text,
  priority smallint not null default 0,
  wake_at timestamptz not null,
  claimed_by text,
  claimed_until timestamptz,
  attempt int not null default 0
) with (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.1, autovacuum_analyze_scale_factor = 0.05,
        autovacuum_vacuum_threshold = 25, autovacuum_vacuum_cost_delay = 10, autovacuum_vacuum_cost_limit = 1000);
create index wakeup_ready_idx on ${S}.wakeup (wake_at, priority desc) where claimed_by is null;
create index wakeup_claimed_idx on ${S}.wakeup (claimed_until) where claimed_by is not null;
create index wakeup_tenant_claimed_idx on ${S}.wakeup (tenant_id) where claimed_by is not null;
-- At most one run per serial key executes at a time, even if two workers race for it.
create unique index wakeup_serial_uq on ${S}.wakeup (tenant_id, serial_key) where claimed_by is not null and serial_key is not null;

create table ${S}.step (
  run_id text not null references ${S}.run(id) on delete cascade,
  seq int not null,
  kind text not null check (kind in ('step','sleep','wait')),
  name text not null,
  idem_hash text not null,
  status text not null check (status in ('completed','failed','retrying','waiting')),
  result jsonb,
  error jsonb,
  attempt int not null default 1,
  wake_at timestamptz,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (run_id, seq)
) with (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.1, autovacuum_analyze_scale_factor = 0.05);

create table ${S}.wait (
  id text primary key,
  run_id text not null references ${S}.run(id) on delete cascade,
  seq int not null,
  tenant_id text not null,
  event_key text not null,
  scope text not null default '',
  filter jsonb,
  deadline timestamptz,
  status text not null check (status in ('open','matched','timed_out','cancelled')),
  event_id text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (run_id, seq)
) with (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.1, autovacuum_analyze_scale_factor = 0.05);
create index wait_open_idx on ${S}.wait (tenant_id, event_key, scope) where status = 'open';
create index wait_event_idx on ${S}.wait (event_id) where event_id is not null;

create table ${S}.event (
  id text primary key,
  tenant_id text not null,
  key text not null,
  scope text not null default '',
  payload jsonb,
  dedupe_key text,
  matched_runs text[] not null default '{}',
  created_at timestamptz not null default now()
);
create unique index event_dedupe_uq on ${S}.event (tenant_id, dedupe_key) where dedupe_key is not null;
create index event_lookup_idx on ${S}.event (tenant_id, key, scope, created_at);
create index event_created_idx on ${S}.event (created_at);

create table ${S}.worker (
  id text primary key,
  host text not null,
  pid int not null,
  workflows text[] not null,
  concurrency int not null,
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  stopped_at timestamptz,
  stats jsonb not null default '{}'::jsonb
);
`,
  },
  {
    // publish + start in one call, for messages that arrive by the hundred a second: the caller puts it in
    // its own statement. Same steps and the same lock as client.ts; each statement in here sees what was
    // committed before it. An error is returned, not raised, so it never undoes the caller's work.
    version: 2,
    sql: `
create function ${S}.deliver(p jsonb) returns jsonb language plpgsql as $deliver$
declare
  v_event text;
  v_matched text[] := '{}';
  v_run text;
begin
  perform pg_advisory_xact_lock((p ->> 'lock')::bigint);
  insert into ${S}.event (id, tenant_id, key, scope, payload, dedupe_key)
  values (p ->> 'eventId', p ->> 'tenantId', p ->> 'key', p ->> 'scope', p -> 'payload', p ->> 'dedupeKey')
  on conflict (tenant_id, dedupe_key) where dedupe_key is not null do nothing
  returning id into v_event;
  if v_event is not null then
    with m as (
      update ${S}.wait set status = 'matched', event_id = v_event, resolved_at = now()
      where tenant_id = p ->> 'tenantId' and event_key = p ->> 'key' and scope = p ->> 'scope'
        and status = 'open' and (filter is null or coalesce(p -> 'payload', 'null'::jsonb) @> filter)
      returning run_id
    ), w as (
      update ${S}.wakeup set wake_at = now() where run_id in (select run_id from m)
    )
    select coalesce(array_agg(run_id), '{}') into v_matched from m;
    if cardinality(v_matched) > 0 then
      update ${S}.event set matched_runs = v_matched where id = v_event;
    end if;
  end if;
  with ins as (
    insert into ${S}.run (id, tenant_id, workflow, version, serial_key, status, input, idempotency_key, labels)
    values (p ->> 'runId', p ->> 'tenantId', p ->> 'workflow', (p ->> 'version')::int, p ->> 'serialKey',
      'queued', (p -> 'input') || jsonb_build_object('matched', to_jsonb(v_matched)), p ->> 'idempotencyKey',
      coalesce(p -> 'labels', '{}'::jsonb))
    on conflict (tenant_id, workflow, idempotency_key) where idempotency_key is not null do nothing
    returning id
  ), wk as (
    insert into ${S}.wakeup (run_id, tenant_id, workflow, version, serial_key, priority, wake_at)
    select id, p ->> 'tenantId', p ->> 'workflow', (p ->> 'version')::int, p ->> 'serialKey', 0, now() from ins
  )
  select id into v_run from ins;
  if v_run is not null or cardinality(v_matched) > 0 then
    perform pg_notify(p ->> 'channel', p ->> 'tenantId');
  end if;
  return jsonb_build_object('runId', v_run, 'matched', to_jsonb(v_matched));
exception when others then
  return jsonb_build_object('error', sqlerrm);
end
$deliver$;
`,
  },
];

export const latestMigration = migrations.at(-1)?.version ?? 0;

/** Brings the schema up to date. Safe to call from every process on start: one runs it, the rest wait. */
export async function migrate(sql: Sql, schema: string): Promise<{ applied: number[] }> {
  const s = quoteSchema(schema);
  const applied: number[] = [];
  await sql.begin(async (tx) => {
    await tx.unsafe("select pg_advisory_xact_lock($1::bigint)", [lockKey(`kairos:migrate:${schema}`)]);
    await tx.unsafe(`create schema if not exists ${s}`);
    await tx.unsafe(
      `create table if not exists ${s}.migration (version int primary key, applied_at timestamptz not null default now())`,
    );
    const rows = await tx.unsafe<{ v: number | null }[]>(`select max(version) as v from ${s}.migration`);
    const current = rows[0]?.v ?? 0;
    for (const m of migrations) {
      if (m.version <= current) continue;
      await tx.unsafe(m.sql.replaceAll(S, s));
      await tx.unsafe(`insert into ${s}.migration (version) values ($1)`, [m.version]);
      applied.push(m.version);
    }
  });
  return { applied };
}
