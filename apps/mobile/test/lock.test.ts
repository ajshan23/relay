import assert from "node:assert/strict";
import { it } from "node:test";
import { locksAfter, readLock } from "../src/lib/lock-rules";

it("is off unless one of its choices was kept", () => {
  assert.equal(readLock(null), null);
  assert.equal(readLock(""), null);
  assert.equal(readLock("7"), null);
  assert.deepEqual(readLock("0"), { after: 0 });
  assert.deepEqual(readLock("900"), { after: 900 });
});

it("locks after the chosen time away, and not before", () => {
  const minute = { after: 60 };
  assert.equal(locksAfter(minute, 1_000, 60_999), false);
  assert.equal(locksAfter(minute, 1_000, 61_000), true);
  assert.equal(locksAfter({ after: 0 }, 1_000, 1_000), true);
  // Putting the phone's clock back doesn't open it.
  assert.equal(locksAfter(minute, 100_000, 50_000), true);
});
