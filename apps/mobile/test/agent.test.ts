import assert from "node:assert/strict";
import { it } from "node:test";
import type { Agent } from "../src/lib/agent";
import { doing, whoOf } from "../src/lib/agent-words";

const agent = (over: Partial<Agent>): Agent => ({
  id: "a",
  name: "Mira",
  role: "",
  status: "live",
  answerUnclaimed: true,
  afterHours: false,
  ...over,
});

it("says who the agent answers", () => {
  assert.equal(whoOf(agent({})), "everyone");
  assert.equal(whoOf(agent({ afterHours: true })), "closed");
  // Without new chats, the hours don't matter.
  assert.equal(whoOf(agent({ answerUnclaimed: false, afterHours: true })), "automations");
  assert.equal(doing(agent({})), "Answers every new chat");
  assert.equal(doing(agent({ status: "paused" })), "Doesn't answer anyone now");
});
