import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBatcher, createInOrder } from "../src/batch";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("working in groups", () => {
  it("sends the first at once and gathers the rest, each with its own answer", async () => {
    const groups: number[][] = [];
    // The first group runs until it's let go, however slow the machine is.
    let letGo: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let begun: () => void = () => {};
    const running = new Promise<void>((resolve) => {
      begun = resolve;
    });
    const double = createBatcher(async (items: number[]) => {
      groups.push(items);
      begun();
      await held;
      return items.map((x) => x * 2);
    });
    const first = double(1);
    await running;
    const rest = Promise.all([2, 3, 4].map(double));
    letGo();
    assert.equal(await first, 2);
    assert.deepEqual(await rest, [4, 6, 8]);
    assert.deepEqual(groups, [[1], [2, 3, 4]]);
  });

  it("keeps groups to their size, and to so many at a time", async () => {
    let running = 0;
    let most = 0;
    let largest = 0;
    const work = createBatcher(
      async (items: number[]) => {
        most = Math.max(most, ++running);
        largest = Math.max(largest, items.length);
        await wait(3);
        running--;
        return items;
      },
      { max: 10, parallel: 2 },
    );
    const all = await Promise.all(Array.from({ length: 95 }, (_, i) => work(i)));
    assert.deepEqual(
      all,
      Array.from({ length: 95 }, (_, i) => i),
    );
    assert.equal(largest, 10);
    assert.equal(most, 2);
  });

  it("lets one bad item fail alone", async () => {
    const work = createBatcher(async (items: number[]) => {
      if (items.includes(3)) throw new Error("bad item");
      return items;
    });
    const results = await Promise.allSettled([1, 2, 3, 4].map(work));
    assert.deepEqual(
      results.map((r) => r.status),
      ["fulfilled", "fulfilled", "rejected", "fulfilled"],
    );
    assert.equal(await work(5), 5);
  });

  it("asks only once when told to", async () => {
    let asked = 0;
    const work = createBatcher(
      async () => {
        asked++;
        throw new Error("connection lost");
      },
      { alone: false },
    );
    const results = await Promise.allSettled([1, 2, 3].map(work));
    assert.ok(results.every((r) => r.status === "rejected"));
    assert.equal(asked, 1);
  });
});

describe("in order", () => {
  it("runs one key's work one after another, even after a failure, and others meanwhile", async () => {
    const inOrder = createInOrder();
    const log: string[] = [];
    const job =
      (name: string, ms: number, fail = false) =>
      async () => {
        await wait(ms);
        log.push(name);
        if (fail) throw new Error(name);
      };
    const results = await Promise.allSettled([
      inOrder("asha", job("a1", 20)),
      inOrder("asha", job("a2", 1, true)),
      inOrder("asha", job("a3", 1)),
      inOrder("omar", job("o1", 5)),
    ]);
    assert.deepEqual(log, ["o1", "a1", "a2", "a3"]);
    assert.equal(results[1]?.status, "rejected");
  });
});
