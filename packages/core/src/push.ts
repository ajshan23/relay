import { z } from "zod";
import { previewLine } from "./inbox-format";
import type { Preview } from "./inbox-types";

/*
 * Notifications on phones: what a phone wants to hear, and what one says. The API keeps the choices, the worker
 * (push/send.ts) decides by them, and the app shows them.
 */

const minuteOfDay = z.number().int().min(0).max(1439);

export const pushSettingsSchema = z.object({
  /** "all": every message a customer sends. "needed": only when nobody but the team will answer. */
  when: z.enum(["all", "needed", "off"]),
  mutedBranchIds: z.array(z.string().max(60)).max(200),
  /** Minutes after midnight on the phone's clock. `from` may be later than `to`: over the night. */
  quiet: z.object({ from: minuteOfDay, to: minuteOfDay }).nullable(),
  /** The phone's time zone, for the quiet hours. */
  timezone: z.string().max(60),
  /** Show the customer's words, or only that they wrote. */
  showText: z.boolean(),
});
export type PushSettings = z.infer<typeof pushSettingsSchema>;

export const defaultPushSettings: PushSettings = {
  when: "all",
  mutedBranchIds: [],
  quiet: null,
  timezone: "UTC",
  showText: true,
};

/** Expo's address of one phone. */
export const pushTokenPattern = /^Expo(nent)?PushToken\[[\w-]{10,100}\]$/;

/** Something to tell the team's phones (queue "push", job "tell"). */
export type PushNews = {
  organizationId: string;
  conversationId: string;
  /** The customer's message; null when the AI agent handed the chat over. */
  messageId: string | null;
  /**
   * "message": a customer wrote. "needed": and nobody but the team will answer. "not_sent": what `userId` planned
   * didn't go out. "call": a customer calls right now.
   */
  why: "message" | "needed" | "not_sent" | "call";
  callId?: string;
  /** Only for this person. */
  userId?: string;
  /** Why the AI agent handed over, or why it didn't go. */
  reason?: string;
};

/** Minutes after midnight in a time zone; UTC when the zone is unknown. */
function minutesIn(timezone: string, now: Date): number {
  const read = (timeZone: string) => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(now);
    const of = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    return of("hour") * 60 + of("minute");
  };
  try {
    return read(timezone);
  } catch {
    return read("UTC");
  }
}

export function isQuiet(s: Pick<PushSettings, "quiet" | "timezone">, now: Date): boolean {
  if (!s.quiet || s.quiet.from === s.quiet.to) return false;
  const { from, to } = s.quiet;
  const at = minutesIn(s.timezone, now);
  return from < to ? at >= from && at < to : at >= from || at < to;
}

/** How a phone hears some news: with a sound, silently (quiet hours), or not at all. */
export function howToTell(
  s: PushSettings,
  news: Pick<PushNews, "why" | "messageId">,
  branchId: string | null,
  now: Date,
): "sound" | "silent" | null {
  if (s.when === "off" || (branchId && s.mutedBranchIds.includes(branchId))) return null;
  // Somebody waits at the other end, or their own message didn't go: also for who only wants to be needed.
  if (news.why === "not_sent" || news.why === "call") return isQuiet(s, now) ? "silent" : "sound";
  if (s.when === "needed" && news.why !== "needed") return null;
  // Every message was told already when it came in; "and it's yours to answer" would say it twice.
  if (s.when === "all" && news.why === "needed" && news.messageId) return null;
  return isQuiet(s, now) ? "silent" : "sound";
}

/** The words of a notification. */
export function pushWords(chat: {
  title: string;
  kind: "direct" | "group";
  /** What the customer wrote; null for a hand-over. */
  preview: Preview | null;
  agentName: string | null;
  reason: string | null;
  showText: boolean;
}): { title: string; body: string } {
  if (!chat.preview) {
    const why =
      chat.showText && chat.reason ? `: ${chat.reason.charAt(0).toLowerCase()}${chat.reason.slice(1)}` : "";
    return {
      title: `${chat.title} needs you${why}`,
      body: `${chat.agentName ?? "Your AI agent"} handed this chat to the team.`,
    };
  }
  const line = previewLine(chat.preview, chat.kind);
  return { title: chat.title, body: chat.showText ? line.slice(0, 400) : "New message" };
}
