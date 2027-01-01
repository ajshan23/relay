import type { CallEntry } from "@relay/core/inbox-types";
import { minutes } from "./message-words";

/** What was kept of a call. */
export type Kept = {
  recordingRequested: boolean;
  recording: { attachmentId: string; status: "pending" | "stored" | "failed" } | null;
  transcript: {
    durationSec: number | null;
    lines: { speaker: "business" | "customer"; start: number; text: string }[];
  } | null;
  summary: { text: string; nextSteps: string[] } | null;
};

/** Something is still on its way from WhatsApp. */
export function stillComing(k: Kept): boolean {
  if (!k.recordingRequested) return k.recording?.status === "pending";
  const sound = k.recording ? k.recording.status === "pending" : true;
  return sound || !k.transcript || (!k.summary && k.transcript.lines.length > 0);
}

/** How a call went, in a few words: "Missed", "You called, 2:05", "Mira answered, 0:48". */
export function callLine(
  c: Pick<CallEntry, "direction" | "status" | "durationSec" | "by">,
  /** This person's id. */
  me: string | undefined,
): { words: string; missed: boolean } {
  const length = c.durationSec === null ? null : minutes(c.durationSec);
  const who = c.by === null ? null : c.by.id && c.by.id === me ? "You" : c.by.name;
  const out = c.direction === "outbound";
  const say = (words: string, missed = false) => ({ words, missed });
  if (c.status === "missed") return out ? say("They didn't answer") : say("Missed", true);
  if (c.status === "rejected") return out ? say("They declined") : say("Declined", true);
  if (c.status === "failed") return say("It didn't go through", true);
  if (c.status === "ringing") return say("Ringing now");
  const talked = out ? (who ? `${who} called` : "Outgoing call") : who ? `${who} answered` : "Answered";
  if (c.status === "active" || c.status === "connecting") return say(`${talked}, going on now`);
  return say(length ? `${talked}, ${length}` : talked);
}
