import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type AutomationDefinition,
  answerParts,
  describeRun,
  emptyDefinition,
  matchText,
  nodeSpecs,
  validateDefinition,
  type WaitWebhookConfig,
  waitWebhookValue,
} from "../src/automations";
import { answerLink, answerScope, matchScope, readAnswerLink } from "../src/webhook-answer";

const key = "a-key-only-for-tests";

describe("a customer's own link", () => {
  const link = answerLink("https://relay.example/", key, "run_01abc", "payment");
  const token = link.split("/").at(-1) as string;

  it("is always the same for one run and step, and says which", () => {
    assert.match(link, /^https:\/\/relay\.example\/webhooks\/answer\/run_01abc\.payment\.[\w-]{32}$/);
    assert.equal(answerLink("https://relay.example", key, "run_01abc", "payment"), link);
    assert.deepEqual(readAnswerLink(key, token), { runId: "run_01abc", name: "payment" });
  });

  it("can't be made up, changed, or read with another key", () => {
    const mac = token.split(".").at(-1);
    for (const bad of [
      `run_01abd.payment.${mac}`,
      `run_01abc.refund.${mac}`,
      `run_01abc.payment.${"a".repeat(32)}`,
      "run_01abc.payment",
      `${token}x`,
      "",
    ])
      assert.equal(readAnswerLink(key, bad), null, bad);
    assert.equal(readAnswerLink("another-key", token), null);
    assert.equal(readAnswerLink("", token), null);
  });
});

describe("matching by a value", () => {
  it("takes a number and its text as the same, and a phone however it's written", () => {
    const of = (v: unknown) => matchScope("aut_1", "payment", v);
    assert.equal(of(1001), of(" 1001 "));
    assert.equal(of("+971 50-123 4567"), of("971501234567"));
    assert.notEqual(of("1001"), of("1002"));
    assert.notEqual(of("A-1"), of("a-1"));
    assert.notEqual(of("1001"), matchScope("aut_2", "payment", "1001"));
    assert.notEqual(of("1001"), matchScope("aut_1", "refund", "1001"));
    for (const nothing of ["", "  ", null, undefined]) assert.equal(of(nothing), null);
    // Only what starts with a plus is read as a phone: these are two different orders.
    assert.notEqual(matchText("12-3456789"), matchText("1-23456789"));
    assert.notEqual(answerScope("run_1", "payment"), answerScope("run_2", "payment"));
  });
});

describe("what is kept", () => {
  it("has every picked part, by name", () => {
    const pick = [
      { name: "status", path: "payment.status" },
      { name: "amount", path: "payment.amount" },
      { name: "note", path: "note" },
    ];
    const parts = answerParts([{ pick }], { payment: { status: "paid", amount: 250 }, secret: "x" });
    assert.deepEqual(parts, { "payment.status": "paid", "payment.amount": 250, note: null });
    assert.deepEqual(waitWebhookValue(pick, parts), {
      status: "paid",
      amount: 250,
      note: null,
      text: "paid",
    });
    assert.deepEqual(waitWebhookValue([], {}), { text: "" });
  });
});

type Wait = Partial<WaitWebhookConfig>;
function flow(wait: Wait, o: { url?: string; say?: string; none?: boolean } = {}): AutomationDefinition {
  const def = emptyDefinition({ type: "message_received", mode: "any" });
  def.nodes = [
    {
      id: "api",
      type: "call_api",
      version: 1,
      config: {
        ...nodeSpecs.call_api.defaults(),
        url: o.url ?? "https://pay.example/new?back={{callback.payment}}",
        saveAs: "order",
        pick: [{ name: "id", path: "id" }],
      },
    },
    {
      id: "wait",
      type: "wait_webhook",
      version: 1,
      config: {
        ...nodeSpecs.wait_webhook.defaults(),
        saveAs: "payment",
        timeoutMinutes: 60,
        pick: [{ name: "status", path: "status" }],
        ...wait,
      },
    },
    {
      id: "ok",
      type: "send_message",
      version: 1,
      config: { text: o.say ?? "Payment {{values.payment.status}}.", media: null },
    },
    { id: "end", type: "end", version: 1, config: {} },
  ];
  def.edges = [
    { id: "1", source: "trigger", sourceHandle: "next", target: "api" },
    { id: "2", source: "api", sourceHandle: "next", target: "wait" },
    { id: "3", source: "api", sourceHandle: "failed", target: "end" },
    { id: "4", source: "wait", sourceHandle: "arrived", target: "ok" },
    ...(o.none === false ? [] : [{ id: "5", source: "wait", sourceHandle: "none", target: "end" }]),
  ];
  return def;
}
const codes = (d: AutomationDefinition) => validateDefinition(d).map((i) => `${i.level}:${i.code}`);
const plain = "https://pay.example/new";
const match = { by: "match", matchPath: "order.id", matchValue: "{{values.order.id}}" } as const;

describe("checks before publishing", () => {
  it("passes both ways of knowing the customer", () => {
    assert.deepEqual(codes(flow({})), []);
    assert.deepEqual(codes(flow(match, { url: plain })), []);
  });

  it("notices a link nobody gets, one without a step, and one shown to the customer", () => {
    assert.deepEqual(codes(flow({}, { url: plain })), ["error:CALLBACK_UNUSED"]);
    assert.deepEqual(codes(flow(match)), ["error:CALLBACK_MISSING"]);
    assert.deepEqual(codes(flow({ saveAs: "refund" }, { say: "Hi" })), [
      "error:CALLBACK_MISSING",
      "error:CALLBACK_UNUSED",
    ]);
    assert.deepEqual(codes(flow({}, { say: "Pay: {{callback.payment}}" })), ["error:CALLBACK_SHOWN"]);
  });

  it("wants a value that's different for every customer", () => {
    assert.deepEqual(codes(flow({ ...match, matchValue: "paid" }, { url: plain, say: "Hi" })), [
      "error:STEP_SETTINGS",
    ]);
    assert.deepEqual(codes(flow({ ...match, matchPath: "" }, { url: plain, say: "Hi" })), [
      "error:STEP_SETTINGS",
    ]);
    assert.deepEqual(codes(flow({ ...match, matchValue: "{{values.order.total}}" }, { url: plain })), [
      "error:VALUE_PART",
    ]);
  });

  it("wants a way on when nothing comes, and warns after a day", () => {
    assert.deepEqual(codes(flow({}, { none: false })), ["error:NOTHING_CAME_PATH"]);
    assert.deepEqual(codes(flow({ timeoutMinutes: 1440 })), ["warning:WINDOW"]);
  });

  it("lets two steps wait for the same thing, and lets a loop wait in one", () => {
    const def = flow({}, { say: "{{values.payment.status}} {{values.payment.total}}" });
    const again = structuredClone(def.nodes[1]);
    assert.ok(again);
    again.id = "wait2";
    again.config.pick = [{ name: "total", path: "total" }];
    def.nodes.push(again);
    def.edges = def.edges.filter((e) => e.id !== "5");
    def.edges.push(
      { id: "5", source: "wait", sourceHandle: "none", target: "wait2" },
      { id: "6", source: "wait2", sourceHandle: "none", target: "wait2" },
      { id: "7", source: "wait2", sourceHandle: "arrived", target: "ok" },
    );
    // An endless wait is as bad as not knowing when they last wrote, so only the window is warned about.
    assert.deepEqual(codes(def), ["warning:WINDOW"]);
  });
});

describe("the history", () => {
  const def = flow({ pick: [{ name: "status", path: "status" }] });
  const say = (status: string, result: unknown, name = "wait_webhook:wait#1:answer", run = "completed") =>
    describeRun({
      def,
      input: { trigger: { kind: "message", text: "hi" } } as never,
      steps: [
        {
          name,
          kind: name.endsWith("answer") ? "wait" : "step",
          status,
          result,
          error: null,
          startedAt: "2026-12-28T10:00:00Z",
          completedAt: null,
          wakeAt: "2026-12-29T10:00:00Z",
        },
      ],
      messages: {},
      status: run,
      error: null,
      createdAt: "2026-12-28T10:00:00Z",
      finishedAt: null,
    })[1];

  it("says what it waits for, what arrived, and what didn't", () => {
    const waiting = say("waiting", null, undefined, "waiting");
    assert.equal(waiting?.text, "Waiting for “payment” from your system");
    assert.ok(waiting?.until);
    const payload = { requestId: "whr_1", at: "", parts: { status: "paid" } };
    assert.equal(
      say("completed", { timedOut: false, event: { payload } })?.text,
      "“payment” arrived: status “paid”",
    );
    assert.equal(say("completed", { timedOut: true })?.text, "“payment” didn't come in time");
    assert.match(
      say("completed", null, "wait_webhook:wait#1:match")?.text ?? "",
      /the value to recognise it by was empty/,
    );
    assert.equal(say("completed", null, "wait_webhook:wait#1:log")?.text, "Finished");
  });
});
