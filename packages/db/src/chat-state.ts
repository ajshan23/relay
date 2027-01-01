import { sql } from "drizzle-orm";
import * as schema from "./schema";

/*
 * Who has a chat right now, as SQL on the conversation row: shared by the inbox (tags, the Needs you and
 * With AI agent views) and Today (what's waiting, what the AI agent is handling, what it finished).
 *
 * The facts about a chat's messages live on the conversation, kept by database triggers on `message`
 * (migration 0047), so counting a branch's chats reads one row per chat, not all their messages. The
 * worker checks them every hour (maintenance/chat-state.ts).
 */

const cv = schema.conversation;

/** The newest real message ("inbound:contact", "outbound:ai_agent"…): notes, reactions and imported phone history aside. */
const lastReal = sql`${cv.lastReal}`;

/** When the newest real message was sent (the same message as lastReal). */
const lastRealAt = sql<string | null>`${cv.lastRealAt}`;

/** A hand-over note: marked ones carry content.handoff; older ones only say so in words. */
const isHandoffNote = (alias: string) =>
  sql.raw(
    `${alias}.type = 'note' and ${alias}.sender_type = 'ai_agent' and ((${alias}.content -> 'handoff') is not null or ${alias}.content ->> 'text' ~ ' handed this (chat|call) over:')`,
  );

/** The AI agent handed the chat over and no teammate has written to the customer since. */
const handoffPending = sql`(${cv.handoffAt} is not null and ${cv.handoffAt} > coalesce(${cv.teamRepliedAt}, '-infinity'::timestamp))`;

/** The pending hand-over's reason ("billing question"), when there is one. */
const handoffReason = sql<string | null>`(case when ${handoffPending} then ${cv.handoffReason} end)`;

/** When the pending hand-over happened. */
const handoffAt = sql<string | null>`(case when ${handoffPending} then ${cv.handoffAt} end)`;

/**
 * Who has an open direct chat right now: "ai" (an AI agent is answering it), "needs_you" (the
 * customer is waiting for a person: they wrote last, or the agent handed over and nobody has replied
 * yet) or "done" (the agent answered and finished). Null otherwise, and for groups and closed chats.
 */
const aiState = sql<"ai" | "needs_you" | "done" | null>`(case
  when ${cv.kind} <> 'direct' or ${cv.status} <> 'open' then null
  when ${cv.aiAgentId} is not null then 'ai'
  when ${cv.automationRunId} is not null then null
  when ${lastReal} like 'inbound:%' or ${handoffPending} then 'needs_you'
  when ${lastReal} = 'outbound:ai_agent' then 'done'
end)`;

export const chatState = {
  aiState,
  lastReal,
  lastRealAt,
  handoffPending,
  handoffReason,
  handoffAt,
  isHandoffNote,
};
