import assert from "node:assert/strict";
import { it } from "node:test";
import { callLine, type Kept, stillComing } from "../src/lib/call-words";

const mira = { id: null, name: "Mira" };
const asha = { id: "u1", name: "Asha" };
const say = (
  direction: "inbound" | "outbound",
  status: string,
  by: typeof mira | typeof asha | null,
  s = 65,
) => callLine({ direction, status, by, durationSec: s }, "u1").words;

it("says how a call went, for a phone's list", () => {
  assert.equal(say("inbound", "ended", mira), "Mira answered, 1:05");
  assert.equal(say("inbound", "ended", asha), "You answered, 1:05");
  assert.equal(say("outbound", "ended", asha), "You called, 1:05");
  assert.equal(say("inbound", "missed", null), "Missed");
  // Nobody here missed anything when a customer doesn't pick up.
  assert.equal(say("outbound", "missed", asha), "They didn't answer");
  assert.deepEqual(
    callLine({ direction: "outbound", status: "missed", by: asha, durationSec: null }, "u2").missed,
    false,
  );
});

it("asks for the recording until everything is here, and not without one", () => {
  const kept = (over: Partial<Kept>): Kept => ({
    recordingRequested: true,
    recording: { attachmentId: "a", status: "stored" },
    transcript: { durationSec: 9, lines: [{ speaker: "customer", start: 0, text: "Hi" }] },
    summary: { text: "x", nextSteps: [] },
    ...over,
  });
  assert.equal(stillComing(kept({})), false);
  assert.equal(stillComing(kept({ summary: null })), true);
  assert.equal(stillComing(kept({ recording: null })), true);
  // Nothing was said, so nothing is summed up.
  assert.equal(stillComing(kept({ summary: null, transcript: { durationSec: 2, lines: [] } })), false);
  assert.equal(
    stillComing({ recordingRequested: false, recording: null, transcript: null, summary: null }),
    false,
  );
});
