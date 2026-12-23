/*
 * Sends one test report, to see that error tracking is set up: pnpm --filter @relay/worker errors:test
 */
import { reportError } from "@relay/errors";
import { flushErrors, startErrors } from "@relay/errors/node";

if (!startErrors({ service: "worker" })) {
  console.log("SENTRY_DSN is not set: errors are only logged.");
  process.exit(1);
}
const reference = reportError(new Error("A test of Relay's error tracking"), {
  area: "test",
  level: "warning",
  group: "test",
});
await flushErrors(5_000);
console.log(`Sent. Look for reference:${reference} in Sentry.`);
