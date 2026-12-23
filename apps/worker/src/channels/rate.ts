import { whatsappPerSecond } from "@relay/channels";
import type { schema } from "@relay/db";
import type { Redis } from "ioredis";
import { channels } from "./registry";

/*
 * How fast one number may send, shared by the outbox (which enforces it) and the broadcast engine
 * (which plans with it). Broadcasts stop a little below the limit, so replies always have room.
 */

type Account = Pick<typeof schema.channelAccount.$inferSelect, "id" | "type" | "providerMeta">;

/** For channels that don't state a speed. */
const DEFAULT_PER_SECOND = 70;
/** The share of a number's speed broadcasts may use; the rest is kept for replies. */
const BULK_SHARE = 0.85;

export function perSecondFor(account: Pick<Account, "type" | "providerMeta">, bulk = false): number {
  const limit =
    account.type === "whatsapp"
      ? whatsappPerSecond(account.providerMeta)
      : (channels().get(account.type)?.capabilities.broadcast?.perSecond ?? DEFAULT_PER_SECOND);
  return bulk ? Math.max(1, Math.floor(limit * BULK_SHARE)) : limit;
}

/** Counts a send only when it's allowed, so waiting broadcast messages never use up the replies' room. */
const TAKE = `
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used >= tonumber(ARGV[1]) then return 0 end
redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], 3)
return 1`;

/** Takes one of this second's sends for the number: 0 to send now, else how many ms to wait. */
export async function takeSend(redis: Redis, accountId: string, perSecond: number): Promise<number> {
  const now = Date.now();
  const key = `rate:send:${accountId}:${Math.floor(now / 1000)}`;
  if (await redis.eval(TAKE, 1, key, perSecond)) return 0;
  // Into the next second, spread out so the waiting messages don't all come back at its first moment.
  return 1000 - (now % 1000) + Math.floor(Math.random() * 500);
}
