import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

/*
 * The browser rules are on every kind of answer: data, a page, a refusal, a redirect. No real data.
 * Run: npx tsx --env-file=../../.env --test test/browser-rules.test.ts
 */
process.env.DATABASE_URL =
  process.env.ACCESS_TEST_DATABASE_URL ?? "postgres://relay:relay@localhost:5544/relay_drill";
process.env.NODE_ENV = "test";
assert.match(process.env.DATABASE_URL, /localhost|127\.0\.0\.1/, "these tests only run on a local database");

const { createApp } = await import("../src/app");
const { createContext } = await import("../src/context");
const ctx = createContext();
const app = createApp(ctx);

after(async () => {
  await ctx.close();
  setTimeout(() => process.exit(), 200).unref();
});

describe("browser rules", () => {
  for (const path of ["/health", "/api/me", "/api/auth/get-session", "/u/not-a-link", "/l/none", "/nowhere"])
    it(`are on ${path}`, async () => {
      const { headers } = await app.request(path);
      assert.equal(headers.get("x-content-type-options"), "nosniff");
      assert.equal(headers.get("x-frame-options"), "DENY");
      assert.match(String(headers.get("content-security-policy")), /frame-ancestors 'none'/);
      assert.ok(headers.get("strict-transport-security"));
    });
});
