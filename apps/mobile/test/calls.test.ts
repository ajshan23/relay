import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import {
  type CallInfo,
  callLength,
  createCalls,
  type Line,
  type LineState,
  NoMicrophone,
} from "../src/lib/call-machine";

let now = 0;
let log: string[] = [];
let calls: Record<string, CallInfo> = {};
let onState: (s: LineState) => void = () => undefined;
/** Set to hold a step back until the test lets it go on. */
let gate: Partial<Record<string, Promise<void>>> = {};
let fails: Partial<Record<string, Error>> = {};

const step = async (name: string) => {
  log.push(name);
  await gate[name];
  if (fails[name]) throw fails[name];
};
const info = (over: Partial<CallInfo>): CallInfo => ({
  id: "c1",
  conversationId: "chat",
  direction: "inbound",
  status: "ringing",
  ringingAt: new Date(now).toISOString(),
  contactName: "Priya",
  channelName: "Front desk",
  offerSdp: "their offer",
  ...over,
});
const line: Line = {
  offer: async () => "my offer",
  answer: async (o) => {
    log.push(`got ${o}`);
    return "my answer";
  },
  accept: async (a) => void log.push(`accept ${a}`),
  mute: (on) => log.push(`mute ${on}`),
  speaker: (on) => log.push(`speaker ${on}`),
  close: () => log.push("line closed"),
};
const make = () =>
  createCalls({
    now: () => now,
    openLine: async (on) => {
      await step("open");
      onState = on;
      return line;
    },
    server: {
      live: async () => Object.values(calls).filter((c) => c.status === "ringing"),
      call: async (id) => {
        const c = calls[id];
        if (!c) throw new Error("not found");
        return c;
      },
      place: async (_chat, sdp) => {
        await step(`place ${sdp}`);
        const c = info({ id: "out", direction: "outbound", offerSdp: null });
        calls.out ??= c;
        return c;
      },
      answer: (id, sdp) => step(`answer ${id} ${sdp}`),
      decline: (id) => step(`decline ${id}`),
      hangup: (id) => step(`hangup ${id}`),
    },
  });
const held = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { wait: promise, go: () => resolve() };
};
const tick = () => new Promise((r) => setTimeout(r, 1));

beforeEach(() => {
  now = 1_000_000;
  log = [];
  calls = {};
  gate = {};
  fails = {};
});

it("rings, is answered, and ends when they hang up", async () => {
  const c = make();
  calls.c1 = info({});
  await c.heard({ callId: "c1", status: "ringing", direction: "inbound" });
  await c.heard({ callId: "c1", status: "ringing", direction: "inbound" });
  assert.equal(c.now().ringing.length, 1);
  await c.answer("c1");
  assert.deepEqual(log, ["open", "got their offer", "answer c1 my answer"]);
  assert.equal(c.now().live?.state, "connecting");
  assert.deepEqual(c.now().ringing, []);
  onState("connected");
  assert.equal(c.now().live?.state, "talking");
  calls.c1 = info({ status: "ended" });
  await c.heard({ callId: "c1", status: "ended", direction: "inbound" });
  assert.equal(c.now().live, null);
  assert.equal(c.now().over?.words, "Call ended");
  // They hung up: there's nobody to tell.
  assert.ok(!log.includes("hangup c1") && log.includes("line closed"));
});

it("stops ringing when a teammate picks up, when put away, and after a minute", async () => {
  const c = make();
  calls.c1 = info({});
  calls.c2 = info({ id: "c2" });
  calls.c3 = info({ id: "c3" });
  await c.look();
  assert.equal(c.now().ringing.length, 3);
  calls.c1 = info({ status: "active" });
  await c.heard({ callId: "c1", status: "active", direction: "inbound" });
  c.ignore("c2");
  await c.look();
  assert.deepEqual(
    c.now().ringing.map((x) => x.id),
    ["c3"],
  );
  now += 61_000;
  c.tidy();
  assert.deepEqual(c.now().ringing, []);
  assert.deepEqual(log, []);
});

it("hung up before WhatsApp was told, it rings on for the team", async () => {
  const c = make();
  calls.c1 = info({});
  await c.look();
  const open = held();
  gate.open = open.wait;
  const answering = c.answer("c1");
  await tick();
  await c.hangup();
  open.go();
  await answering;
  assert.deepEqual(log, ["open", "line closed"]);
});

it("hung up while WhatsApp was being told, WhatsApp hears that as well", async () => {
  const c = make();
  calls.c1 = info({});
  await c.look();
  const told = held();
  gate["answer c1 my answer"] = told.wait;
  const answering = c.answer("c1");
  await tick();
  await tick();
  await c.hangup();
  told.go();
  await answering;
  assert.ok(log.filter((x) => x === "hangup c1").length >= 1);
  assert.equal(c.now().live, null);
});

it("without the microphone it says so and rings on", async () => {
  const c = make();
  calls.c1 = info({});
  await c.look();
  fails.open = new NoMicrophone();
  await assert.rejects(c.answer("c1"), NoMicrophone);
  assert.equal(c.now().live, null);
  assert.equal(c.now().ringing.length, 1);
});

it("a teammate was faster: it says so and stops", async () => {
  const c = make();
  calls.c1 = info({});
  await c.look();
  fails["answer c1 my answer"] = new Error("Asha answered this call.");
  await assert.rejects(c.answer("c1"), /Asha answered/);
  assert.deepEqual([c.now().live, c.now().ringing.length], [null, 0]);
  assert.ok(log.includes("line closed"));
});

it("calls a customer: calling, ringing, connecting, talking", async () => {
  const c = make();
  await c.call({ conversationId: "chat", name: "Priya" });
  assert.equal(c.now().live?.state, "calling");
  await c.heard({ callId: "out", status: "ringing", direction: "outbound" });
  assert.equal(c.now().live?.state, "ringing");
  calls.out = info({ id: "out", direction: "outbound", status: "active", answerSdp: "their answer" });
  await Promise.all([c.heard({ callId: "out", status: "active", direction: "outbound" }), c.check()]);
  // Applied once, also when two looks cross.
  assert.equal(log.filter((x) => x === "accept their answer").length, 1);
  assert.equal(c.now().live?.state, "connecting");
  onState("connected");
  now += 5_000;
  onState("connected");
  assert.equal(c.now().live?.since, 1_000_000);
  c.mute(true);
  c.speaker(true);
  assert.deepEqual([c.now().live?.muted, c.now().live?.speaker], [true, true]);
  await c.hangup();
  assert.ok(log.includes("hangup out"));
});

it("says when they didn't answer, declined, or it never went through", async () => {
  for (const [status, words] of [
    ["missed", "Priya didn't answer"],
    ["rejected", "Priya declined"],
    ["failed", "The call didn't go through"],
  ] as const) {
    const c = make();
    calls = {};
    await c.call({ conversationId: "chat", name: "Priya" });
    calls.out = info({ id: "out", direction: "outbound", status });
    await c.check();
    assert.equal(c.now().over?.words, words);
  }
});

it("hung up while the call was being placed, it's taken back", async () => {
  const c = make();
  const placing = held();
  gate["place my offer"] = placing.wait;
  const calling = c.call({ conversationId: "chat", name: "Priya" });
  await tick();
  await c.hangup();
  placing.go();
  await calling;
  assert.ok(log.includes("hangup out"));
  assert.equal(c.now().live, null);
});

it("one call at a time, and a lost connection ends it", async () => {
  const c = make();
  await c.call({ conversationId: "chat", name: "Priya" });
  calls.c1 = info({});
  await c.heard({ callId: "c1", status: "ringing", direction: "inbound" });
  await c.answer("c1");
  assert.equal(c.now().live?.id, "out");
  onState("failed");
  await tick();
  assert.equal(c.now().over?.words, "The connection was lost");
  assert.ok(log.includes("hangup out"));
});

it("writes how long it lasts", () => {
  assert.equal(callLength(7_400), "0:07");
  assert.equal(callLength(750_000), "12:30");
  assert.equal(callLength(3_723_000), "1:02:03");
});
