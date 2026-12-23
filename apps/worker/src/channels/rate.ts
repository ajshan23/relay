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

/** After Meta says "too fast": half the speed, then a little more every second until it's back to normal. */
const SLOW_SHARE = 0.5;
const RECOVER_PER_SECOND = 0.02;
const slowKey = (accountId: string) => `rate:slow:${accountId}`;

/**
 * Counts a send only when it's allowed, so waiting broadcast messages never use up the replies' room.
 * KEYS: this second's count, the number's slowdown. ARGV: its speed, now (s).
 */
const TAKE = `
local limit = tonumber(ARGV[1])
local slow = redis.call('HMGET', KEYS[2], 'share', 'at')
if slow[1] then
  local share = math.min(1, tonumber(slow[1]) + (tonumber(ARGV[2]) - tonumber(slow[2])) * ${RECOVER_PER_SECOND})
  limit = math.max(1, math.floor(limit * share))
end
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if used >= limit then return 0 end
redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], 3)
return 1`;

/** Takes one of this second's sends for the number: 0 to send now, else how many ms to wait. */
export async function takeSend(redis: Redis, accountId: string, perSecond: number): Promise<number> {
  const now = Date.now();
  const second = Math.floor(now / 1000);
  const key = `rate:send:${accountId}:${second}`;
  if (await redis.eval(TAKE, 2, key, slowKey(accountId), perSecond, second)) return 0;
  // Into the next second, spread out so the waiting messages don't all come back at its first moment.
  return 1000 - (now % 1000) + Math.floor(Math.random() * 500);
}

/** The channel said this number sends too fast: everything from it slows down for a while. */
export async function slowDown(redis: Redis, accountId: string) {
  const key = slowKey(accountId);
  const second = Math.floor(Date.now() / 1000);
  const [share, at] = await redis.hmget(key, "share", "at");
  // Many sends hit the limit in the same moment: that's one slowdown, not ten.
  if (at && second - Number(at) < 3) return;
  const now = share && at ? Math.min(1, Number(share) + (second - Number(at)) * RECOVER_PER_SECOND) : 1;
  await redis
    .multi()
    .hset(key, { share: Math.max(0.05, now * SLOW_SHARE), at: second })
    .expire(key, Math.ceil(1 / RECOVER_PER_SECOND))
    .exec();
}
