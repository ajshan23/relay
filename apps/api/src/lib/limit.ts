import type { Context } from "hono";
import type { AppContext } from "../context";

/*
 * Counting uses in Redis, for what anyone on the internet can call and what costs money each time.
 * Fixed windows: simple, one round trip, and a burst across the edge of two windows does no harm here.
 */

export type Limit = { key: string; max: number; seconds: number };

/**
 * Counts one use against each limit in turn and stops at the first one that's full, so someone who is
 * over their own limit doesn't use up everyone else's. "unknown" when Redis can't be asked.
 */
export async function useUp(ctx: AppContext, limits: Limit[]): Promise<"ok" | "full" | "unknown"> {
  try {
    for (const l of limits) {
      const key = `limit:${l.key}:${Math.floor(Date.now() / 1000 / l.seconds)}`;
      const res = await ctx.redis.multi().incr(key).expire(key, l.seconds).exec();
      const n = Number(res?.[0]?.[1]);
      if (!Number.isFinite(n)) return "unknown";
      if (n > l.max) return "full";
    }
    return "ok";
  } catch {
    return "unknown";
  }
}

/**
 * Who is calling, for counting. nginx sets X-Real-IP itself, so a visitor can't choose it;
 * X-Forwarded-For keeps whatever they sent in front, so only its last entry is ours. IPv6 visitors
 * have a whole /64 to themselves, so that is what counts as one.
 */
export function visitorOf(c: Context): string {
  const ip =
    c.req.header("x-real-ip")?.trim() ||
    c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ||
    "local";
  if (!ip.includes(":") || /^::ffff:/i.test(ip)) return ip.replace(/^::ffff:/i, "");
  const [head = "", tail = ""] = ip.toLowerCase().split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail.split(":").filter(Boolean);
  const middle = ip.includes("::") ? Array(Math.max(0, 8 - left.length - right.length)).fill("0") : [];
  return [...left, ...middle, ...right].slice(0, 4).join(":");
}
