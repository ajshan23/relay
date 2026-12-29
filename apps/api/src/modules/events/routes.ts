import { EVENT_LOG_MAX, eventLogKey, type InboxEvent, inboxChannel, publishInboxEvent } from "@relay/core";
import { createBatcher } from "@relay/core/batch";
import { type Access, canAnywhere, canSeeChat, reachableBranchIds } from "@relay/core/permissions";
import { inArray, loadAccessFor, schema } from "@relay/db";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, can, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";
import { type ChatInfo, createFeeds } from "./feed";
import { createEventHub } from "./hub";

/*
 * GET /api/events: live updates for the open inbox, as Server-Sent Events.
 * The worker and the API publish small hints to Redis (see @relay/core inbox.ts); this forwards the
 * ones about conversations the caller can reach. The browser refetches what it shows, so a missed
 * event only delays a refresh, and on reconnect the browser refetches everything. Handing events out to
 * the tabs is in feed.ts.
 *
 * `?branch=` limits the stream to the branch the browser shows (the app always passes it), so a busy
 * branch never makes the other branches' inboxes refetch.
 *
 * Served by its own process (src/realtime.ts), not the main API: thousands of open tabs never compete
 * with ordinary requests, and deploying the API doesn't drop everyone's live connection.
 */

const HEARTBEAT_MS = 25_000;
/** Presence entries older than this are gone (browsers repeat "viewing" every 20 s). */
const PRESENCE_TTL_S = 40;
const presenceKey = (conversationId: string) => `relay:presence:${conversationId}`;
const BRANCHES_REFRESH_MS = 60_000;

/**
 * Each person's access (grants), shared by all their open tabs on this process and refreshed once a
 * minute: one query per person, not one per tab. A change of access reaches open tabs within a minute.
 */
function createAccessCache(ctx: AppContext) {
  type Entry = { at: number; access: Promise<Access | null>; now: Access | null };
  const entries = new Map<string, Entry>();
  // Drop people who closed their tabs a while ago.
  setInterval(() => {
    const cutoff = Date.now() - BRANCHES_REFRESH_MS * 5;
    for (const [key, e] of entries) if (e.at < cutoff) entries.delete(key);
  }, BRANCHES_REFRESH_MS * 5).unref();
  function load(a: Access) {
    const key = `${a.orgId}:${a.userId}`;
    const hit = entries.get(key);
    if (hit && Date.now() - hit.at < BRANCHES_REFRESH_MS) return hit.access;
    const access = loadAccessFor(ctx.db, a.orgId, a.userId);
    // Until the answer is here, the one before it counts.
    const entry: Entry = { at: Date.now(), access, now: hit?.now ?? null };
    access.then(
      (now) => {
        entry.now = now;
      },
      // A failed lookup isn't kept, so the next event asks again.
      () => {
        if (entries.get(key) !== entry) return;
        if (hit) entries.set(key, { ...hit, at: 0 });
        else entries.delete(key);
      },
    );
    entries.set(key, entry);
    return access;
  }
  return {
    access: load,
    /**
     * What this person may see, without waiting: refreshed in the background once a minute. Null when
     * they've been removed, so their tabs go quiet rather than keep the access they connected with.
     */
    now(a: Access): Access | null {
      const hit = entries.get(`${a.orgId}:${a.userId}`);
      if (!hit || Date.now() - hit.at >= BRANCHES_REFRESH_MS) void load(a).catch(() => undefined);
      return hit ? hit.now : null;
    },
    size: () => entries.size,
  };
}

/**
 * A conversation's branch, number and assignee, for deciding who hears about it. Shared by every
 * open stream on this process and at most a second old, so a reassignment is seen right away.
 */
function createChatCache(ctx: AppContext) {
  const entries = new Map<string, { at: number; info: Promise<ChatInfo | null> }>();
  // Many chats change in the same moment: they're looked up together.
  const lookUp = createBatcher(
    async (ids: string[]) => {
      const rows = await ctx.db
        .select({
          id: schema.conversation.id,
          orgId: schema.conversation.organizationId,
          branchId: schema.conversation.branchId,
          channelId: schema.conversation.channelAccountId,
          assignedUserId: schema.conversation.assignedUserId,
        })
        .from(schema.conversation)
        .where(inArray(schema.conversation.id, ids));
      const byId = new Map(rows.map((r) => [r.id, r]));
      return ids.map((id): ChatInfo | null => byId.get(id) ?? null);
    },
    { max: 200, parallel: 2 },
  );
  return (conversationId: string, maxAgeMs = 1000) => {
    const hit = entries.get(conversationId);
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.info;
    const info = lookUp(conversationId);
    info.catch(() => entries.delete(conversationId));
    entries.set(conversationId, { at: Date.now(), info });
    if (entries.size > 50_000) entries.clear();
    return info;
  };
}

/** Whether an event is this person's business. `info` is the chat it's about. */
export function mayHear(a: Access, event: InboxEvent, info: ChatInfo | null): boolean {
  if (event.type === "template.updated") return canAnywhere(a, "templates.view");
  if (event.type === "conversation.read" && event.userId !== a.userId) return false;
  // A mention is for the person mentioned only.
  if (event.type === "mention" && event.userId !== a.userId) return false;
  // Your own presence never comes back to you.
  if (event.type === "presence" && event.userId === a.userId) return false;
  // Only chats they may see: their branches and numbers, and (by role) only their own or unassigned.
  if (!info || info.orgId !== a.orgId || !canSeeChat(a, info)) return false;
  // Somebody's chat is theirs to answer, so only they get a notification about it.
  if (event.type === "team.needed") return !info.assignedUserId || info.assignedUserId === a.userId;
  // A call rings for whoever may answer it: they see the chat and may reply on that number.
  if (event.type === "call.updated")
    return can(a, "chats.reply", { branchId: info.branchId, channelId: info.channelId });
  return true;
}

/** Kept events after `since` (see @relay/core inbox.ts); `after` is null when some may be missing. */
async function readLog(ctx: AppContext, orgId: string, since: string | null) {
  const key = eventLogKey(orgId);
  const text = ([id, fields]: [string, string[]]) => `{"_id":"${id}",${(fields[1] ?? "{}").slice(1)}`;
  try {
    // From `since` itself: still being there proves nothing after it was dropped.
    const [entries, newest] = await Promise.all([
      since ? ctx.redis.xrange(key, since, "+", "COUNT", EVENT_LOG_MAX * 2) : Promise.resolve([]),
      ctx.redis.xrevrange(key, "+", "-", "COUNT", 1),
    ]);
    const known = !!since && entries[0]?.[0] === since;
    return { after: known ? entries.slice(1).map(text) : null, cursor: newest[0]?.[0] ?? null };
  } catch {
    return { after: null, cursor: null }; // Without the log, the browser loads everything again.
  }
}

export function eventRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));
  const hub = createEventHub(ctx.config.REDIS_URL);
  const reach = createAccessCache(ctx);
  const chat = createChatCache(ctx);
  const feeds = createFeeds({
    listen: (orgId, onMessage) => hub.listen(inboxChannel(orgId), onMessage),
    chat: (conversationId) => chat(conversationId),
    allowed: mayHear,
    log: (orgId, since) => readLog(ctx, orgId, since),
  });
  // Proxies (the web app's /api rewrite in development, CDNs later) must pass events through as they
  // come: no compression (no-transform), no buffering. Set after the handler; streamSSE sets its own.
  app.use(async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "no-cache, no-transform");
    c.res.headers.set("X-Accel-Buffering", "no");
  });

  app.get("/", async (c) => {
    const access = c.var.access;
    const only = c.req.query("branch") || null;
    const atStart = reachableBranchIds(access);
    if (only && atStart !== "all" && !atStart.has(only)) return fail(c, 403, "forbidden");
    // The last event the browser had: its own reconnects send a header, a new stream ?since=.
    const last = c.req.header("last-event-id") || c.req.query("since") || "";
    const since = /^\d{1,16}-\d{1,16}$/.test(last) ? last : null;
    // Loaded before the first event, which needs it at once.
    await reach.access(access);
    return streamSSE(c, async (stream) => {
      let closed = false;
      let stop: (() => void) | undefined;
      stream.onAbort(() => {
        closed = true;
        stop?.();
      });
      const tab = await feeds.open(
        access.orgId,
        {
          branchId: only,
          access: () => reach.now(access),
          write: (text) => stream.write(text),
          close: () => stream.abort(),
        },
        since,
      );
      stop = tab.leave;
      try {
        await stream.writeSSE({
          event: "ready",
          // Anything missed? Then the browser loads everything again.
          data: JSON.stringify({ resync: !tab.complete }),
          // Everything up to here is on its way in the updates after this one.
          ...(tab.complete || !tab.cursor ? {} : { id: tab.cursor }),
          // Different for everyone, so a restart doesn't bring all tabs back in the same second.
          retry: 1000 + Math.floor(Math.random() * 4000),
        });
        tab.start();
        while (!closed) {
          await stream.sleep(HEARTBEAT_MS);
          if (closed) break;
          // Keeps what they may see fresh in quiet times too, so the next event is judged at once.
          await reach.access(access).catch(() => null);
          tab.ping();
        }
      } finally {
        stop();
      }
    });
  });

  /*
   * Teammate presence: who has a conversation open, and who is typing in it. Only inside Relay (the
   * customer never sees it). Browsers send "viewing" when they open a conversation and every 20 s,
   * "typing" at most every 3 s while typing, and "left" when they close it. Kept in Redis for 40 s so
   * a tab opened later sees who is already there, and published as a live event to the branch.
   */
  /** The conversation's company and branch, if the caller can see it. */
  async function reachable(access: AccessEnv["Variables"]["access"], conversationId: string) {
    const info = await chat(conversationId, 60_000);
    if (!info || info.orgId !== access.orgId) return null;
    const now = await reach.access(access);
    if (!now) return null;
    return canSeeChat(now, info) ? info : null;
  }

  const lastWrite = new Map<string, number>();
  app.post("/presence", async (c) => {
    const access = c.var.access;
    const parsed = await parseBody(
      c,
      z.object({ conversationId: z.string().max(60), state: z.enum(["viewing", "typing", "left"]) }),
    );
    if ("error" in parsed) return parsed.error;
    const { conversationId, state } = parsed.data;
    const conv = await reachable(access, conversationId);
    if (!conv) return fail(c, 404, "not_found");
    // Only people who can reply show as typing.
    if (
      state === "typing" &&
      !can(access, "chats.reply", { branchId: conv.branchId, channelId: conv.channelId })
    )
      return c.body(null, 204);
    // At most one write per person per conversation per second ("left" always goes through).
    const k = `${access.userId}:${conversationId}`;
    if (state !== "left" && Date.now() - (lastWrite.get(k) ?? 0) < 1000) return c.body(null, 204);
    lastWrite.set(k, Date.now());
    if (lastWrite.size > 50_000) lastWrite.clear();
    const name = c.var.user.name || c.var.user.email;
    const key = presenceKey(conversationId);
    if (state === "left") await ctx.redis.hdel(key, access.userId);
    else
      await ctx.redis
        .multi()
        .hset(key, access.userId, JSON.stringify({ name, state, at: Date.now() }))
        .expire(key, PRESENCE_TTL_S)
        .exec();
    await publishInboxEvent(ctx.redis, access.orgId, {
      type: "presence",
      conversationId,
      branchId: conv.branchId,
      userId: access.userId,
      name,
      state,
    });
    return c.body(null, 204);
  });

  // Who else is in a conversation right now.
  app.get("/presence", async (c) => {
    const access = c.var.access;
    const conversationId = c.req.query("conversationId") ?? "";
    if (!(await reachable(access, conversationId))) return fail(c, 404, "not_found");
    const all = await ctx.redis.hgetall(presenceKey(conversationId));
    const cutoff = Date.now() - PRESENCE_TTL_S * 1000;
    const people = Object.entries(all)
      .map(([userId, raw]) => {
        try {
          return { userId, ...(JSON.parse(raw) as { name: string; state: string; at: number }) };
        } catch {
          return null;
        }
      })
      .filter((p): p is NonNullable<typeof p> => !!p && p.userId !== access.userId && p.at > cutoff);
    return c.json({ people });
  });

  return {
    app,
    /** This process's Redis subscriber, shared with the website visitors' streams. */
    hub,
    /** Open streams, subscribed organizations and cached people on this process, for health checks. */
    stats: () => ({ ...hub.stats(), ...feeds.stats(), people: reach.size() }),
    close: () => hub.close(),
  };
}
