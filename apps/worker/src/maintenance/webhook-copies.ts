import { idAt } from "@relay/core";
import { webhookLimits } from "@relay/core/automations";
import { type createDb, sql } from "@relay/db";

/*
 * Every webhook is stored as it came, so it can be run again after a bug (scripts/replay-webhooks.ts).
 * That's worth something for a few weeks, and then only takes space: this deletes copies older than 30
 * days, every night, oldest first and a group at a time. What they became (chats, messages, files) is
 * stored on its own and isn't touched. Channels stop sending a webhook again after 7 days at most, so an
 * old one never comes back as new. A copy that was never worked through stays: it may be a message
 * nobody has seen.
 *
 * What came in on automations' own links (webhook_request) goes after a week: it's only a log, and holds
 * customers' details.
 */

type Db = ReturnType<typeof createDb>["db"];

export const KEEP_WEBHOOKS_DAYS = 30;
const GROUP = 1_000;
/** Most in one night (a big backlog takes a few nights), so other housekeeping isn't held up for long. */
const PER_NIGHT = 200_000;

export function createWebhookCopySweep({ db }: { db: Db }) {
  const old = (days: number, now: Date) => new Date(now.getTime() - days * 24 * 60 * 60_000);
  /** Deletes a group at a time, with a breath between groups, so messages never wait behind this. */
  async function empty(remove: (limit: number) => Promise<ArrayLike<unknown>>, group: number, most: number) {
    let deleted = 0;
    while (deleted < most) {
      const rows = await remove(Math.min(group, most - deleted));
      deleted += rows.length;
      if (rows.length < group) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return deleted;
  }
  return async ({ now = new Date(), group = GROUP, most = PER_NIGHT } = {}) => {
    const before = old(KEEP_WEBHOOKS_DAYS, now);
    const deleted = await empty(
      (limit) =>
        db.execute<{ id: string }>(sql`
        delete from webhook_event where id in (
          select id from webhook_event
          -- Ids sort by time: this reads only the old end of the table, however big it is.
          where id < ${idAt("webhookEvent", before)}
            and received_at < ${before.toISOString()}::timestamptz at time zone 'utc'
            and processed_at is not null
          order by id limit ${limit})
        returning id`),
      group,
      most,
    );
    if (deleted) console.log(`webhook copies: ${deleted} older than ${KEEP_WEBHOOKS_DAYS} days deleted`);
    const requests = await empty(
      (limit) =>
        db.execute<{ id: string }>(sql`
        delete from webhook_request where id in (
          select id from webhook_request
          where id < ${idAt("webhookRequest", old(webhookLimits.keepDays, now))}
          order by id limit ${limit})
        returning id`),
      group,
      most,
    );
    if (requests)
      console.log(`webhook requests: ${requests} older than ${webhookLimits.keepDays} days deleted`);
    return { deleted, ...(requests ? { requests } : {}) };
  };
}
