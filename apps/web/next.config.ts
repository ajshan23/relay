import { execFileSync } from "node:child_process";
import type { NextConfig } from "next";

/** The commit being built, so an error in a browser says which version it had. */
function release() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim().slice(0, 12);
  } catch {
    return "";
  }
}

/**
 * Source maps turn an error in the shrunk code back into our own lines. They're only made when they can be
 * uploaded (scripts/upload-source-maps.sh, which then deletes them), so they're never on the site.
 */
const sourceMaps = !!process.env.SENTRY_AUTH_TOKEN;

const nextConfig: NextConfig = {
  transpilePackages: ["@relay/ui", "@relay/core", "@relay/errors"],
  serverExternalPackages: ["@sentry/node"],
  env: { NEXT_PUBLIC_RELEASE: process.env.RELAY_RELEASE || release() },
  productionBrowserSourceMaps: sourceMaps,
  // The browser talks to the API through the web app's own origin, so sign-in cookies are first-party.
  async rewrites() {
    const api = process.env.API_URL ?? "http://localhost:3201";
    // Live update streams have their own process (apps/api/src/realtime.ts); first match wins.
    const realtime = process.env.REALTIME_URL ?? "http://localhost:3203";
    return [
      { source: "/api/events", destination: `${realtime}/api/events` },
      { source: "/api/events/:path*", destination: `${realtime}/api/events/:path*` },
      { source: "/api/:path*", destination: `${api}/api/:path*` },
      // Automations' tracked links (link buttons): counted by the API, which forwards to the page.
      { source: "/l/:code", destination: `${api}/l/:code` },
      // Automations' own links, for other systems. On the server nginx already sends /webhooks/ to the API.
      { source: "/webhooks/in/:path*", destination: `${api}/webhooks/in/:path*` },
      { source: "/webhooks/answer/:token", destination: `${api}/webhooks/answer/:token` },
      // Unsubscribe links in email broadcasts: the API shows the page and records the choice.
      { source: "/u/:token", destination: `${api}/u/:token` },
    ];
  },
  // Uploads pass through the /api rewrite: allow the biggest file a channel takes (WhatsApp documents
  // are up to 100 MB). The API checks each kind's own limit.
  experimental: { proxyClientMaxBodySize: "110mb" },
  // Next's development badge covers the account menu, panel close buttons or the ask bar in every corner.
  devIndicators: false,
  cacheComponents: true,
  turbopack: {
    debugIds: sourceMaps,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
