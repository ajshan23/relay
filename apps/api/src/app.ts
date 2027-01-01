import { StorageFullError } from "@relay/db";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import type { AppContext } from "./context";
import { internalError } from "./lib/internal-error";
import { adminRoutes } from "./modules/admin/routes";
import { agentRoutes } from "./modules/agents/routes";
import { tryLinkRoutes } from "./modules/agents/try-link";
import { auth } from "./modules/auth/auth";
import { authOptionsRoutes } from "./modules/auth/routes";
import { linkRoutes } from "./modules/automations/links";
import { automationRoutes } from "./modules/automations/routes";
import { googleCallbackRoutes } from "./modules/bookings/google";
import { bookingRoutes } from "./modules/bookings/routes";
import { branchRoutes } from "./modules/branches/routes";
import { broadcastRoutes } from "./modules/broadcasts/routes";
import { callRoutes } from "./modules/calls/routes";
import { catalogRoutes } from "./modules/catalog/routes";
import { channelRoutes } from "./modules/channels/routes";
import { contactImportRoutes } from "./modules/contacts/imports";
import { contactListRoutes } from "./modules/contacts/lists";
import { contactFieldRoutes, contactRoutes, contactViewRoutes, tagRoutes } from "./modules/contacts/routes";
import { conversationRoutes } from "./modules/conversations/routes";
import { starRoutes } from "./modules/conversations/stars";
import { developerGraphRoutes } from "./modules/developers/graph";
import { developerKeyRoutes } from "./modules/developers/keys";
import { mediaRoutes } from "./modules/files/media";
import { fileRoutes } from "./modules/files/routes";
import { groupRoutes } from "./modules/groups/routes";
import { healthRoutes } from "./modules/health/routes";
import { insightsRoutes } from "./modules/insights/routes";
import { meRoutes } from "./modules/me/routes";
import { placeRoutes } from "./modules/places/routes";
import { pushRoutes } from "./modules/push/routes";
import { quickReplyRoutes } from "./modules/quick-replies/routes";
import { settingsRoutes } from "./modules/settings/routes";
import { startRoutes } from "./modules/start/routes";
import { roleRoutes, teamRoutes } from "./modules/team/routes";
import { templateRoutes } from "./modules/templates/routes";
import { unsubscribeRoutes } from "./modules/unsubscribe/routes";
import { webchatRoutes } from "./modules/webchat/public";
import { automationAnswerRoutes, automationWebhookRoutes } from "./modules/webhooks/automations";
import { googleCalendarWebhookRoutes } from "./modules/webhooks/google-calendar";
import { metaWebhookRoutes } from "./modules/webhooks/meta";
import { sesWebhookRoutes } from "./modules/webhooks/ses";

/**
 * One module per folder under src/modules. A module owns its routes, logic and queries,
 * and other modules use it only through what it exports.
 *
 * Everything the browser calls lives under /api, which the web app proxies to this server.
 */
export function createApp(ctx: AppContext) {
  const app = new Hono();

  // Log method + path only. Hono's built-in logger includes the query string, which can carry
  // developer keys (?access_token=), OAuth codes and password-reset tokens.
  app.use(async (c, next) => {
    const started = Date.now();
    await next();
    let path = c.req.path;
    try {
      path = new URL(c.req.url).pathname;
    } catch {}
    // The secret of an automation's link is in its path.
    path = path.replace(/^(\/webhooks\/(?:in|answer)\/).+/, "$1…");
    console.log(`${c.req.method} ${path} ${c.res.status} ${Date.now() - started}ms`);
  });
  // Browser rules on everything the API answers (the unsubscribe page too): the web app's own rules, in
  // apps/web/next.config.ts, aren't added to what it passes on from here.
  app.use(async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'self'; object-src 'none'");
    c.header("Strict-Transport-Security", "max-age=31536000");
  });
  app.use(cors({ origin: ctx.config.WEB_URL, credentials: true }));

  // CSRF: cookies are SameSite=Lax, which still treats a sibling *.operium.pro site as same-site, and
  // the body parser accepts text/plain JSON. So reject state-changing /api calls whose Origin isn't the
  // web app. The developer API (/api/graph) is key-authed with no cookies, so it's exempt.
  app.use("/api/*", async (c, next) => {
    const method = c.req.method;
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
    if (c.req.path.startsWith("/api/graph")) return next();
    const origin = c.req.header("origin");
    if (origin && origin !== ctx.config.WEB_URL) return c.json({ error: "bad_origin" }, 403);
    return next();
  });

  // Unauthenticated bodies are read (and some parsed) before any check, and nginx allows 110 MB for
  // uploads, so cap the surfaces that take no large upload. Received emails arrive from S3, not here.
  app.use("/webhooks/*", bodyLimit({ maxSize: 6 * 1024 * 1024 }));
  app.use("/api/auth/*", bodyLimit({ maxSize: 256 * 1024 }));
  app.use("/api/try-link/*", bodyLimit({ maxSize: 256 * 1024 }));

  app.route("/health", healthRoutes(ctx));
  app.route("/webhooks/meta", metaWebhookRoutes(ctx));
  app.route("/webhooks/ses", sesWebhookRoutes(ctx));
  app.route("/webhooks/google-calendar", googleCalendarWebhookRoutes(ctx));
  app.route("/webhooks/in", automationWebhookRoutes(ctx));
  app.route("/webhooks/answer", automationAnswerRoutes(ctx));
  // Tracked links from automations' link buttons (public: customers' phones open them).
  app.route("/l", linkRoutes(ctx));
  // Unsubscribe links in email broadcasts (public).
  app.route("/u", unsubscribeRoutes(ctx));
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));
  app.route("/api/auth-options", authOptionsRoutes());
  app.route("/api/me", meRoutes(ctx));
  app.route("/api/admin", adminRoutes(ctx));
  app.route("/api/branches", branchRoutes(ctx));
  app.route("/api/team", teamRoutes(ctx));
  app.route("/api/roles", roleRoutes(ctx));
  app.route("/api/conversations", conversationRoutes(ctx));
  app.route("/api/stars", starRoutes(ctx));
  app.route("/api/channels", channelRoutes(ctx));
  app.route("/api/calls", callRoutes(ctx));
  app.route("/api/places", placeRoutes(ctx));
  app.route("/api/media", mediaRoutes(ctx));
  app.route("/api/groups", groupRoutes(ctx));
  app.route("/api/templates", templateRoutes(ctx));
  app.route("/api/quick-replies", quickReplyRoutes(ctx));
  app.route("/api/push", pushRoutes(ctx));
  app.route("/api/broadcasts", broadcastRoutes(ctx));
  app.route("/api/automations", automationRoutes(ctx));
  app.route("/api/agents", agentRoutes(ctx));
  app.route("/api/start", startRoutes(ctx));
  // Trying an agent from a shared link (public: the person has no account).
  app.route("/api/try-link", tryLinkRoutes(ctx));
  // The chat on businesses' own websites (public: visitors have no account).
  app.route("/api/webchat", webchatRoutes(ctx));
  // Google sends managers back here without ?branch=, so before the branch-scoped routes.
  app.route("/api/bookings/google/callback", googleCallbackRoutes(ctx));
  app.route("/api/bookings", bookingRoutes(ctx));
  app.route("/api/catalog", catalogRoutes(ctx));
  app.route("/api/settings", settingsRoutes(ctx));
  app.route("/api/developers/keys", developerKeyRoutes(ctx));
  // The developer API: Meta's Cloud API paths with a Relay key instead of a Meta token (no session).
  app.route("/api/graph", developerGraphRoutes(ctx));
  const insights = insightsRoutes(ctx);
  app.route("/api/insights", insights.insights);
  app.route("/api/today", insights.today);
  // Sub-paths first, so "/api/contacts/:id" doesn't swallow them.
  app.route("/api/contacts/fields", contactFieldRoutes(ctx));
  app.route("/api/contacts/views", contactViewRoutes(ctx));
  app.route("/api/contacts/lists", contactListRoutes(ctx));
  app.route("/api/contacts/imports", contactImportRoutes(ctx));
  app.route("/api/tags", tagRoutes(ctx));
  app.route("/api/contacts", contactRoutes(ctx));
  // Live updates (/api/events) are served by their own process: see src/realtime.ts.
  app.route("/api", fileRoutes(ctx));

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  app.onError((err, c) => {
    // Any upload past the business's storage limit, wherever it was stored.
    if (err instanceof StorageFullError) return c.json({ error: "storage_full", message: err.message }, 413);
    return internalError(err, c, "api");
  });

  return app;
}
