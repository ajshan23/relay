import type { Agent } from "./agent";

/** What an agent does right now, in words. */
export const STATUS: Record<Agent["status"], { label: string; tone: "good" | "warning" | "ai" }> = {
  live: { label: "Live", tone: "good" },
  paused: { label: "Paused", tone: "warning" },
  testing: { label: "Being tested", tone: "ai" },
  draft: { label: "Not live yet", tone: "warning" },
};

export type Who = "everyone" | "closed" | "automations";

export const whoOf = (a: Pick<Agent, "answerUnclaimed" | "afterHours">): Who =>
  !a.answerUnclaimed ? "automations" : a.afterHours ? "closed" : "everyone";

export const WHO: Record<Who, string> = {
  everyone: "Every new chat",
  closed: "Only when you're closed",
  automations: "Only chats your automations hand over",
};

/** One line under its name. */
export function doing(a: Agent): string {
  if (a.status === "live") return `Answers ${WHO[whoOf(a)].replace(/^./, (c) => c.toLowerCase())}`;
  if (a.status === "testing") return "Answers only the people who test it";
  if (a.status === "paused") return "Doesn't answer anyone now";
  return "Finish teaching and testing it on the website first";
}
