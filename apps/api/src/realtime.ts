import "./errors-realtime";
import { serve } from "@hono/node-server";
import { flushErrors } from "@relay/errors/node";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { createContext } from "./context";
import { internalError } from "./lib/internal-error";
import { eventRoutes } from "./modules/events/routes";
import { webchatStreamRoutes } from "./modules/webchat/stream";

/*
 * The realtime process: only the live update streams browsers keep open, the team's (GET /api/events) and
 * website visitors' (GET /api/events/visitor). Separate
 * from the main API (src/index.ts) so that thousands of idle connections never compete with ordinary
 * requests, it can be scaled on its own (streams are independent, no sticky sessions needed), and the
 * API can be deployed without dropping everyone's connection. Same code, sessions and Redis as the API.
 *
 * Run with `pnpm --filter @relay/realtime dev` (part of `pnpm dev`). The web app sends /api/events here
 * (REALTIME_URL); everything else under /api goes to the API.
 */

const ctx = createContext();
const events = eventRoutes(ctx);
const visitors = webchatStreamRoutes(ctx, events.hub);

const app = new Hono();
app.use(cors({ origin: ctx.config.WEB_URL, credentials: true }));
app.get("/health", (c) => c.json({ ok: true, ...events.stats(), ...visitors.stats() }));
// Before the team's stream, which asks for a sign-in.
app.route("/api/events/visitor", visitors.app);
app.route("/api/events", events.app);
app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((err, c) => internalError(err, c, "live updates"));

const server = serve(
  { fetch: app.fetch, port: ctx.config.REALTIME_PORT, hostname: ctx.config.HOST },
  (info) => {
    console.log(`realtime listening on http://${ctx.config.HOST}:${info.port}`);
  },
);

async function shutdown() {
  // Open streams end here; browsers reconnect on their own (EventSource retries) to another process.
  server.close();
  events.close();
  await ctx.close();
  await flushErrors();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
