import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { Kairos } from "../src/index";
import { fast, setup, teardown, waitFor } from "./helpers";

/* deliver(): publish and start in one database call, for the caller's own statement. */

let kairos: Kairos;
before(async () => {
  kairos = await setup();
});
after(() => teardown(kairos));

type Result = { runId: string | null; matched: string[]; error?: string };

describe("deliver", () => {
  it("wakes the run that waits, starts the router with its id, and does nothing twice", async () => {
    const waiter = kairos.workflow<unknown, unknown>({ name: "waiter", version: 1 }, async (ctx) =>
      ctx.waitForEvent("answer", { key: "message", scope: "chat1", timeoutMs: 60_000 }),
    );
    const router = kairos.workflow<{ said: string; matched: string[] }, unknown>(
      { name: "router", version: 1 },
      async (_ctx, input) => input,
    );
    const worker = kairos.worker({ workflows: [waiter, router], ...fast });
    await worker.start();
    const waiting = await kairos.start(waiter, {}, { tenantId: "org" });
    await waitFor(kairos, waiting.runId, ["waiting"]);

    const say = async () => {
      const { fn, argument } = kairos.deliver(
        {
          tenantId: "org",
          key: "message",
          scope: "chat1",
          payload: { text: 'It\'s "fine"' },
          dedupeKey: "msg1",
        },
        router,
        { said: "hello" },
        { serialKey: "chat1", idempotencyKey: "in:msg1", labels: { chat: "chat1" } },
      );
      const [row] = await kairos.sql.unsafe<{ r: Result }[]>(`select ${fn}($1::text::jsonb) as r`, [
        argument,
      ]);
      return row?.r as Result;
    };
    const first = await say();
    assert.deepEqual(first.matched, [waiting.runId]);
    assert.ok(first.runId);
    const routed = await waitFor(kairos, first.runId, ["completed"]);
    assert.deepEqual(routed.run.output, { said: "hello", matched: [waiting.runId] });
    assert.deepEqual(routed.run.labels, { chat: "chat1" });
    assert.equal(routed.run.serial_key, "chat1");
    const answered = await waitFor(kairos, waiting.runId, ["completed"]);
    assert.match(JSON.stringify(answered.run.output), /fine/);

    const again = await say();
    assert.deepEqual(again, { runId: null, matched: [] });
    await worker.stop();
  });

  it("returns an error instead of raising it, so the caller's work stands", async () => {
    const [row] = await kairos.sql.unsafe<{ r: Result }[]>(
      `select "${kairos.schema}".deliver('{"lock":"not a number"}'::jsonb) as r`,
    );
    assert.ok(row?.r.error);
  });
});
