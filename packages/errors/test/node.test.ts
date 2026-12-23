import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { after, before, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { reportError, reportProblem } from "../src/index";
import { watchJobs } from "../src/jobs";
import { createLimit } from "../src/limit";
import { flushErrors, startErrors } from "../src/node";
import { fakeSentry } from "./fake-sentry";

/* Error tracking against a stand-in for Sentry that remembers exactly what left. */

let sentry: Awaited<ReturnType<typeof fakeSentry>>;
let clock = 1_000_000;
const quiet = { error: console.error, warn: console.warn };
const logged: string[] = [];

before(async () => {
  sentry = await fakeSentry();
  for (const how of ["error", "warn"] as const)
    console[how] = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  process.env.RELAY_RELEASE = "abc123";
  assert.equal(startErrors({ service: "worker", dsn: sentry.dsn, limits: { now: () => clock } }), true);
});
beforeEach(() => {
  sentry.events.length = 0;
  sentry.bodies.length = 0;
  logged.length = 0;
  clock += 20 * 60_000;
});
after(() => {
  Object.assign(console, quiet);
  sentry.close();
});
const received = async () => {
  await flushErrors();
  return sentry.events;
};

/** Reports carry lines of our own code. In these tests that code holds the secret words, so look around it. */
const outsideCode = (value: unknown) =>
  JSON.stringify(value, (key, v) =>
    ["context_line", "pre_context", "post_context"].includes(key) ? undefined : v,
  );

describe("reporting", () => {
  it("says what, where, whose and which version, and gives a reference to quote", async () => {
    const reference = reportError(new TypeError("Cannot read 'x'"), {
      area: "sending",
      orgId: "org_1",
      userId: "usr_1",
      ids: { messageId: "msg_1", broadcastId: null },
    });
    const [e] = await received();
    assert.ok(e);
    assert.equal(e.tags.service, "worker");
    assert.equal(e.tags.area, "sending");
    assert.equal(e.tags.org, "org_1");
    assert.equal(e.tags.reference, reference);
    assert.equal(e.release, "abc123");
    assert.deepEqual(e.user, { id: "usr_1" });
    assert.deepEqual(e.contexts.ids, { messageId: "msg_1" });
    assert.equal(e.exception.values[0]?.type, "TypeError");
    assert.match(e.exception.values[0]?.stacktrace?.frames.at(-1)?.context_line ?? "", /reportError/);
    assert.match(logged[0] ?? "", new RegExp(`\\[sending\\] ref=${reference} org=org_1 messageId=msg_1`));
  });

  it("sends nothing a customer wrote, whatever carries it", async () => {
    const cause = Object.assign(new Error("Key (phone)=(919847012345) already exists"), {
      detail: "Key (phone)=(919847012345)",
      query: "insert…",
      parameters: ["My secret message", "Asha Rao"],
    });
    const error = new Error('Failed query: insert into "message"\nparams: My secret message,Asha Rao', {
      cause,
    });
    // A variable in the function that fails, which the SDK could read too.
    const text = "My secret message";
    try {
      throw Object.assign(error, { text });
    } catch (err) {
      reportError(err, { area: "receiving" });
    }
    await received();
    const all = sentry.bodies.join("\n");
    assert.match(all, /Failed query: insert into/);
    const events = outsideCode(sentry.events);
    for (const secret of ["secret message", "Asha", "98470"]) assert.ok(!events.includes(secret), secret);
  });

  it("turns anything thrown into an error, and never throws itself", async () => {
    for (const odd of ["just words", undefined, null, 42, { message: "from a library" }])
      reportError(odd, { area: "odd" });
    const events = await received();
    assert.ok(events.some((e) => e.exception.values[0]?.value === "just words"));
    assert.ok(events.some((e) => e.exception.values[0]?.value === "from a library"));
  });

  it("keeps a flood to a few reports, and then says how many there were", async () => {
    const boom = () => reportError(new Error("database is away"), { area: "receiving", group: "database" });
    for (let i = 0; i < 5_000; i++) boom();
    assert.equal((await received()).length, 5);
    clock += 61_000;
    boom();
    const events = await received();
    assert.equal(events.length, 6);
    assert.equal(events[5]?.contexts.left_out?.count, 4_995);
    assert.deepEqual(events[5]?.fingerprint, ["receiving", "database"]);
  });

  it("reports a problem nothing threw", async () => {
    reportProblem("40 messages are waiting", { area: "queues", level: "warning" });
    const [e] = await received();
    assert.equal(e?.level, "warning");
    assert.equal(e?.exception.values[0]?.type, "Problem");
  });
});

describe("the limit", () => {
  it("also holds for many different problems at once, and forgets old ones", () => {
    let now = 0;
    const limit = createLimit({ perProblem: 5, perMinute: 60, now: () => now });
    let sent = 0;
    for (let i = 0; i < 1_000; i++) if (limit.take(`p${i}`).send) sent++;
    assert.equal(sent, 60);
    assert.equal(limit.size(), 1_000);
    now = 11 * 60_000;
    assert.equal(limit.take("new").send, true);
    assert.equal(limit.size(), 1);
  });
});

describe("background jobs", () => {
  const worker = () => {
    const w = Object.assign(new EventEmitter(), { name: "outbox" });
    watchJobs(w, {
      area: "sending",
      about: (d: { messageId: string; org: string }) => ({ orgId: d.org, ids: { messageId: d.messageId } }),
    });
    return w;
  };
  const job = (attemptsMade: number) => ({
    id: "job1",
    name: "send",
    data: { messageId: "msg_1", org: "org_1", text: "My secret message" },
    attemptsMade,
    opts: { attempts: 6 },
  });

  it("are news only when they gave up", async () => {
    const w = worker();
    w.emit("failed", job(1), new Error("try again"));
    w.emit("failed", job(5), new Error("try again"));
    assert.equal((await received()).length, 0);
    w.emit("failed", job(6), Object.assign(new Error("gone"), { code: "ECONNRESET" }));
    const [e] = await received();
    assert.equal(e?.tags.org, "org_1");
    assert.deepEqual(e?.contexts.ids, { job: "job1", messageId: "msg_1" });
    assert.deepEqual(e?.fingerprint, ["sending", "send Error ECONNRESET"]);
    assert.ok(!outsideCode(e).includes("secret message"));
  });

  it("aren't news when the failure is an answer", async () => {
    const err = new Error("not on WhatsApp");
    err.name = "UnrecoverableError";
    worker().emit("failed", job(1), err);
    assert.equal((await received()).length, 0);
    assert.match(logged[0] ?? "", /not on WhatsApp/);
  });

  it("report a lost queue connection instead of ending the process", async () => {
    worker().emit("error", Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }));
    assert.deepEqual((await received())[0]?.fingerprint, ["queues", "connection ECONNREFUSED"]);
  });
});

describe("a crash", () => {
  const run = (code: string, dsn: string) =>
    new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
        cwd: fileURLToPath(new URL("..", import.meta.url)),
        env: { PATH: process.env.PATH, SENTRY_DSN: dsn, RELAY_RELEASE: "crash1" },
        stdio: "ignore",
      });
      child.on("exit", resolve);
    });
  const start = `import { startErrors } from "./src/node.ts"; startErrors({ service: "api" });`;

  it("is reported before the process ends, thrown or in a promise", async () => {
    const codes = await Promise.all([
      run(
        `${start} setTimeout(() => { throw new Error("thrown for asha@example.com") }, 10); setInterval(() => {}, 1000);`,
        sentry.dsn,
      ),
      run(`${start} Promise.reject(new Error("rejected")); setInterval(() => {}, 1000);`, sentry.dsn),
    ]);
    assert.deepEqual(codes, [1, 1], "the process still ends, so it's started fresh");
    const values = sentry.events.map((e) => e.exception.values[0]?.value).sort();
    assert.deepEqual(values, ["rejected", "thrown for [email]"]);
    assert.ok(sentry.events.every((e) => e.tags.service === "api" && e.release === "crash1"));
  });

  it("is only logged when error tracking is off", async () => {
    assert.equal(startErrors({ service: "x", dsn: "" }), false);
  });
});
