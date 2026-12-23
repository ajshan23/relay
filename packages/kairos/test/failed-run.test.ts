import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createKairos, type Kairos } from "../src/index";
import { fast, setup, TEST_URL, teardown, waitFor } from "./helpers";

/* A run that ended in an error is said out loud, so the app can tell somebody. */

let first: Kairos;
let kairos: Kairos;
const said: { level: string; message: string; data: Record<string, unknown> }[] = [];
before(async () => {
  first = await setup();
  kairos = createKairos({
    databaseUrl: TEST_URL,
    schema: first.schema,
    log: (level, message, data) => said.push({ level, message, data: data as Record<string, unknown> }),
  });
});
after(async () => {
  await kairos.close();
  await teardown(first);
});

describe("a run that fails", () => {
  it("is logged once, when its tries are used up, with whose it was and why", async () => {
    let tries = 0;
    const wf = kairos.workflow(
      { name: "breaks", version: 1, retries: 2, backoff: { baseMs: 10, maxMs: 20 } },
      async (ctx) =>
        ctx.step("call", () => {
          tries++;
          throw Object.assign(new TypeError("no such thing"), { code: "E_THING" });
        }),
    );
    const worker = kairos.worker({ workflows: [wf], ...fast });
    await worker.start();
    const { runId } = await kairos.start(wf, {}, { tenantId: "org_1" });
    await waitFor(kairos, runId, ["failed"]);
    await worker.stop();
    assert.ok(tries >= 2);
    const errors = said.filter((s) => s.level === "error");
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.message, "run failed");
    const { runId: id, tenantId, workflow, message, code } = errors[0]?.data ?? {};
    assert.deepEqual(
      { id, tenantId, workflow, message, code },
      { id: runId, tenantId: "org_1", workflow: "breaks", message: "no such thing", code: "E_THING" },
    );
  });
});
