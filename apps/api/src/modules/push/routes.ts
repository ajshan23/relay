import { newId } from "@relay/core";
import {
  defaultPushSettings,
  type PushSettings,
  pushSettingsSchema,
  pushTokenPattern,
} from "@relay/core/push";
import { countUnreadChats, eq, or, schema } from "@relay/db";
import { Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { requireSession } from "../auth/session";
import { type AccessEnv, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";

/*
 * Notifications on the phone app. A phone belongs to the sign-in it's used with, so every call here is about
 * "this phone" and none needs an id. The worker sends them (apps/worker/src/push).
 *   GET    /api/push/device    { settings } of this phone, or null when it gets none
 *   PUT    /api/push/device    { token, platform, timezone } starts them; keeps the choices it had
 *   PATCH  /api/push/device    any of the settings
 *   DELETE /api/push/device    stops them
 *   POST   /api/push/test      sends one to this phone
 *   GET    /api/push/badge     { unread }: the number for the app's icon
 */

const registerBody = z.object({
  token: z.string().regex(pushTokenPattern, "That isn't a phone's address."),
  platform: z.enum(["ios", "android"]),
  timezone: z.string().max(60),
});

export function pushRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));
  const d = schema.pushDevice;
  const mine = async (sessionId: string) =>
    (await ctx.db.select().from(d).where(eq(d.sessionId, sessionId)).limit(1))[0] ?? null;

  app.get("/device", async (c) => {
    const device = await mine(c.var.session.id);
    return c.json({ settings: device?.settings ?? null });
  });

  app.put("/device", async (c) => {
    const parsed = await parseBody(c, registerBody);
    if ("error" in parsed) return parsed.error;
    const { token, platform, timezone } = parsed.data;
    const sessionId = c.var.session.id;
    const userId = c.var.user.id;
    const settings = await ctx.db.transaction(async (tx) => {
      // The same phone signed in again, or this sign-in with a new address: one row, with the choices this
      // person had made. Somebody else's choices on the same phone aren't theirs.
      const before = await tx
        .delete(d)
        .where(or(eq(d.token, token), eq(d.sessionId, sessionId)))
        .returning();
      const kept = before.find((b) => b.userId === userId)?.settings;
      const settings: PushSettings = { ...defaultPushSettings, ...kept, timezone };
      await tx.insert(d).values({ id: newId("pushDevice"), sessionId, userId, token, platform, settings });
      return settings;
    });
    return c.json({ settings });
  });

  app.patch("/device", async (c) => {
    const parsed = await parseBody(c, pushSettingsSchema.partial());
    if ("error" in parsed) return parsed.error;
    const device = await mine(c.var.session.id);
    if (!device) return fail(c, 404, "not_found", "Turn notifications on first.");
    const settings = { ...device.settings, ...parsed.data };
    await ctx.db.update(d).set({ settings, updatedAt: new Date() }).where(eq(d.id, device.id));
    return c.json({ settings });
  });

  app.delete("/device", async (c) => {
    await ctx.db.delete(d).where(eq(d.sessionId, c.var.session.id));
    return c.body(null, 204);
  });

  app.post("/test", async (c) => {
    const device = await mine(c.var.session.id);
    if (!device) return fail(c, 404, "not_found", "Turn notifications on first.");
    await enqueue(
      ctx.queues.push,
      "test",
      { deviceId: device.id },
      // One every few seconds, however often it's pressed.
      {
        jobId: `test_${device.id}_${Math.floor(Date.now() / 5_000)}`,
        attempts: 2,
        backoff: { type: "fixed", delay: 2_000 },
        removeOnComplete: { age: 60 },
        removeOnFail: { age: 3600 },
      },
    );
    return c.body(null, 204);
  });

  app.get("/badge", async (c) => {
    const device = await mine(c.var.session.id);
    const unread = await countUnreadChats(ctx.db, c.var.access, device?.settings.mutedBranchIds);
    return c.json({ unread });
  });

  return app;
}
