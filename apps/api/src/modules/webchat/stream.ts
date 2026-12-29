import {
  WEBCHAT_HEARTBEAT_MS,
  WEBCHAT_ONLINE_S,
  type WebchatEvent,
  webchatChannel,
  webchatOnlineKey,
} from "@relay/core/webchat";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { AppContext } from "../../context";
import { visitorOf } from "../../lib/limit";
import { fail } from "../branches/access";
import type { EventHub } from "../events/hub";
import { createWebchatLookup } from "./shared";

/*
 * GET /api/events/visitor: tells a website visitor's open chat that there's something new, on the live
 * updates process (it's under /api/events so that nginx already sends it there). Only hints: the window
 * then loads its own chat. While it's open the visitor counts as online for the team.
 */

/** Windows one visitor, and one address, may have open on this process. */
const PER_VISITOR = 6;
const PER_ADDRESS = 100;

export function webchatStreamRoutes(ctx: AppContext, hub: EventHub) {
  const app = new Hono();
  const find = createWebchatLookup(ctx);
  const open = new Map<string, number>();
  const count = (key: string, by: 1 | -1) => {
    const n = (open.get(key) ?? 0) + by;
    if (n > 0) open.set(key, n);
    else open.delete(key);
  };

  // Proxies must pass it on as it comes: no compression, no buffering. Set last; streamSSE sets its own.
  app.use(async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "no-cache, no-transform");
    c.res.headers.set("X-Accel-Buffering", "no");
  });

  app.get("/", async (c) => {
    const who = await find.visitor(c);
    if (!who) return fail(c, 404, "chat_off");
    const { visitorId } = who;
    const keys = [`v:${visitorId}`, `a:${visitorOf(c)}`];
    if (
      (open.get(keys[0] as string) ?? 0) >= PER_VISITOR ||
      (open.get(keys[1] as string) ?? 0) >= PER_ADDRESS
    )
      return fail(c, 429, "slow_down");
    return streamSSE(c, async (stream) => {
      let closed = false;
      let stop: (() => void) | undefined;
      const here = () =>
        ctx.redis.set(webchatOnlineKey(visitorId), "1", "EX", WEBCHAT_ONLINE_S).catch(() => undefined);
      for (const k of keys) count(k, 1);
      stream.onAbort(() => {
        closed = true;
        stop?.();
      });
      try {
        stop = await hub.listen(webchatChannel(visitorId), (raw) => {
          const { type } = JSON.parse(raw) as WebchatEvent;
          void stream.writeSSE({ event: type, data: "{}" }).catch(() => undefined);
        });
        // The window loads its chat on "ready", so nothing sent before this is missed.
        await stream.writeSSE({ event: "ready", data: "{}" });
        while (!closed) {
          await here();
          await stream.sleep(WEBCHAT_HEARTBEAT_MS);
          if (closed) break;
          await stream.writeSSE({ event: "ping", data: "{}" });
        }
      } finally {
        stop?.();
        for (const k of keys) count(k, -1);
      }
    });
  });

  return { app, stats: () => ({ visitors: [...open.keys()].filter((k) => k.startsWith("v:")).length }) };
}
