import type { TodayChat } from "./today";

/** One of its lists of chats. */
export type TodayList = "waiting" | "handling" | "handled";

/** Relay sends at most this many of a list, so that many may be more. */
const LIST_MAX = 100;
export const listCount = (n: number) => (n >= LIST_MAX ? `${LIST_MAX}+` : String(n));

/** "Good morning, Asha". */
export function greeting(name: string | undefined, hour: number): string {
  const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

/** Why a chat is in a list, in a few words. */
export function whyHere(chat: TodayChat, list: TodayList): string {
  const agent = chat.agentName ?? "The AI agent";
  if (list === "handling") return `${agent} is answering`;
  if (list === "handled") return chat.status === "closed" ? "Closed" : `${agent} answered`;
  const reason = chat.handoffReason?.trim();
  return reason ? reason.charAt(0).toUpperCase() + reason.slice(1) : "No reply yet";
}
