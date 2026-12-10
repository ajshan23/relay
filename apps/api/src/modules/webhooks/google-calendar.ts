import { calendarDepsFrom, connectionForPing } from "@relay/db";
import { Hono } from "hono";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";

/*
 * Google's "this calendar changed" pings, for meeting automations. A ping has no body: the headers
 * name the channel (one per connected calendar, made by the worker) and carry its secret token. The
 * worker reads what changed; this only checks and queues. Mounted at /webhooks/google-calendar,
 * outside /api, because Google calls it directly. Anything else answers 200 too, so Google doesn't
 * keep retrying a channel Relay no longer knows (it ends by itself within a week).
 */
export function googleCalendarWebhookRoutes(ctx: AppContext) {
  const app = new Hono();
  const deps = calendarDepsFrom(ctx.config);

  app.post("/", async (c) => {
    if (!deps) return c.body(null, 204);
    const channelId = c.req.header("x-goog-channel-id") ?? "";
    const token = c.req.header("x-goog-channel-token") ?? "";
    const state = c.req.header("x-goog-resource-state") ?? "";
    const conn = await connectionForPing(ctx.db, deps.secretKey, channelId, token);
    if (!conn) return c.body(null, 204);
    // "sync" only says the channel works; "exists" means events changed.
    if (state === "exists" || state === "not_exists")
      await enqueue(
        ctx.queues.calendar,
        "sync",
        { connectionId: conn.id },
        {
          // Pings in the same few seconds share one read; a later one gets its own.
          jobId: `sync_${conn.id}_${Math.floor(Date.now() / 5000)}`,
          removeOnComplete: 100,
          removeOnFail: 100,
          attempts: 3,
          backoff: { type: "exponential", delay: 5000 },
        },
      );
    return c.body(null, 204);
  });
  return app;
}
