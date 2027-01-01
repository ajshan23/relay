import assert from "node:assert/strict";
import { it } from "node:test";
import type { PlannedMessage } from "@relay/core/inbox-types";
import { laterChoices, laterDays, plannedLine } from "../src/lib/later";

const now = new Date(2027, 0, 1, 14, 10);

it("offers only times before WhatsApp's 24 hours are over", () => {
  const until = new Date(2027, 0, 2, 8, 0);
  assert.deepEqual(
    laterChoices(until, now).map((c) => c.label),
    ["In an hour", "Later today"],
  );
  const days = laterDays(until, now);
  assert.deepEqual(
    days.map((d) => d.label),
    ["Today", "Tomorrow"],
  );
  assert.ok(days.every((d) => d.times.every((t) => t.at < until)));
});

it("offers two weeks when nothing ends, and nothing when it's nearly over", () => {
  assert.equal(laterDays(null, now).length, 14);
  assert.equal(laterChoices(null, now).length, 4);
  assert.deepEqual(laterChoices(new Date(now.getTime() + 60_000), now), []);
  assert.deepEqual(laterDays(new Date(now.getTime() + 60_000), now), []);
});

it("says what comes next, and first what didn't go", () => {
  const plan = (over: Partial<PlannedMessage>) =>
    ({ status: "planned", sendAt: new Date(2027, 0, 2, 9).toISOString(), ...over }) as PlannedMessage;
  assert.equal(plannedLine([], now), null);
  assert.match(plannedLine([plan({})], now)?.text ?? "", /^Goes out tomorrow, 9:00/);
  assert.match(plannedLine([plan({}), plan({})], now)?.text ?? "", /^2 planned, next tomorrow/);
  assert.deepEqual(plannedLine([plan({}), plan({ status: "failed" })], now), {
    failed: true,
    text: "1 message didn't go",
  });
});
