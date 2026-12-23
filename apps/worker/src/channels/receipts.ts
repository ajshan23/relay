import {
  type MessageStatusEvent,
  type StoredStatus,
  shouldApplyStatus,
  statusesBefore,
  toStoredStatus,
} from "@relay/channels";
import type { MessageTick } from "@relay/core";
import { createBatcher } from "@relay/core/batch";
import { type createDb, sql } from "@relay/db";

/*
 * Receipts (sent, delivered, read) of one-to-one messages: three or more for every message sent, so they
 * are saved in groups with one statement. Each message ends on the furthest receipt, whatever the order.
 * Group chats keep a receipt per person instead (see ingest.ts).
 */

type Db = ReturnType<typeof createDb>["db"];

export type Receipt = { accountId: string; event: MessageStatusEvent };
/** The message that moved, or null when nothing changed (an older receipt, or not our message). */
export type Moved = {
  messageId: string;
  conversationId: string;
  organizationId: string;
  branchId: string | null;
  /** Its ticks now; null when it failed (the browser then asks why). */
  tick: MessageTick | null;
};

type Furthest = {
  status: StoredStatus;
  ours: string | null;
  delivered: string | null;
  read: string | null;
  failed: string | null;
  error: string | null;
};

const keyOf = (r: Receipt) => `${r.accountId}\n${r.event.externalId}`;

/** Several receipts of one message as one: the furthest status, with the times all of them bring. */
function combine(group: Receipt[]): Furthest {
  let out: Furthest | null = null;
  for (const { event } of group) {
    const status = toStoredStatus(event.status);
    const at = event.at.toISOString();
    const seen = status === "read" || status === "played";
    const mine: Furthest = {
      status,
      ours: event.ourMessageId,
      delivered: status === "delivered" || seen ? at : null,
      read: seen ? at : null,
      failed: status === "failed" ? at : null,
      error: event.errors.length ? JSON.stringify({ errors: event.errors }) : null,
    };
    if (!out) {
      out = mine;
      continue;
    }
    const later: Furthest = shouldApplyStatus(out.status, status) ? mine : out;
    const arrived = later.status !== "sent" && later.status !== "failed";
    const earliest = (a: string | null, b: string | null) => (a && b ? (a < b ? a : b) : (a ?? b));
    out = {
      ...later,
      ours: later.ours ?? out.ours ?? mine.ours,
      // A message that arrived keeps the first time each thing happened.
      delivered: arrived ? earliest(out.delivered, mine.delivered) : later.delivered,
      read: arrived ? earliest(out.read, mine.read) : later.read,
    };
  }
  return out as Furthest;
}

export function createReceiptWriter(db: Db) {
  return createBatcher<Receipt, Moved | null>(
    async (receipts) => {
      const byMessage = new Map<string, Receipt[]>();
      for (const r of receipts) byMessage.set(keyOf(r), [...(byMessage.get(keyOf(r)) ?? []), r]);
      const rows = [...byMessage.values()].map((group) => {
        const first = group[0] as Receipt;
        const furthest = combine(group);
        return {
          account: first.accountId,
          ext: first.event.externalId,
          ...furthest,
          // The statuses this one is a step forward from: checked again by the update itself.
          before: statusesBefore(furthest.status).join(","),
        };
      });
      const moved = await db.execute<{
        account: string;
        ext: string;
        id: string;
        conversation_id: string;
        organization_id: string;
        branch_id: string | null;
        status: StoredStatus;
        delivered_at: string | null;
        read_at: string | null;
      }>(sql`
        with incoming as (
          select * from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as i(
            account text, ext text, ours text, status text, delivered timestamptz, read timestamptz,
            failed timestamptz, error text, before text)
        ), found as (
          -- By the channel's id, else by our own id it echoes back (the send may not be recorded yet).
          select i.*, coalesce(
            (select m.id from message m where m.channel_account_id = i.account and m.external_id = i.ext),
            (select m.id from message m where m.id = i.ours and m.channel_account_id = i.account)) as message_id
          from incoming i
        ), locked as (
          -- Always in the same order, so two workers never wait for each other.
          select m.id from message m where m.id in (select message_id from found) order by m.id for no key update
        ), moved as (
          update message m set
            status = f.status::message_status,
            external_id = coalesce(m.external_id, f.ext),
            delivered_at = coalesce(m.delivered_at, f.delivered at time zone 'utc'),
            read_at = coalesce(m.read_at, f.read at time zone 'utc'),
            failed_at = coalesce(f.failed at time zone 'utc', m.failed_at),
            error = coalesce(f.error::jsonb, m.error)
          from found f
          where m.id = f.message_id and m.id in (select id from locked)
            and m.status::text = any(string_to_array(f.before, ','))
          returning f.account, f.ext, m.id, m.conversation_id, m.status,
            to_char(m.delivered_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as delivered_at,
            to_char(m.read_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as read_at
        )
        select moved.*, c.organization_id, c.branch_id from moved join conversation c on c.id = moved.conversation_id`);
      const results = new Map(
        moved.map((m) => [
          `${m.account}\n${m.ext}`,
          {
            messageId: m.id,
            conversationId: m.conversation_id,
            organizationId: m.organization_id,
            branchId: m.branch_id,
            tick:
              m.status === "failed"
                ? null
                : {
                    status: m.status as MessageTick["status"],
                    deliveredAt: m.delivered_at,
                    readAt: m.read_at,
                  },
          },
        ]),
      );
      return receipts.map((r) => results.get(keyOf(r)) ?? null);
    },
    { max: 300 },
  );
}
