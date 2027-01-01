import assert from "node:assert/strict";
import { it } from "node:test";
import { inRows } from "../src/lib/by-month";

it("starts a new row with a new month, and keeps every photo", () => {
  const now = new Date(2027, 0, 20);
  const at = (y: number, m: number, d: number) => ({ at: new Date(y, m, d, 12).toISOString() });
  const items = [
    ...[at(2027, 0, 19), at(2027, 0, 18), at(2027, 0, 17), at(2027, 0, 16)],
    at(2027, 0, 3),
    at(2026, 11, 30),
    at(2026, 11, 29),
  ];
  const rows = inRows(items, 3, now).map((r) => ("title" in r ? r.title : r.items.length));
  assert.deepEqual(rows, ["This week", 3, 1, "January", 1, "December 2026", 2]);
  assert.deepEqual(inRows([], 3, now), []);
});
