import { schema, sql } from "@relay/db";

/*
 * Who has a chat right now, as SQL on the conversation row: shared by the inbox (tags, the Needs you and
 * With AI agent views) and Today (what's waiting, what the AI agent is handling, what it finished).
 */

const cv = schema.conversation;

/** The newest real message ("inbound:contact", "outbound:ai_agent"…): notes, reactions and imported phone history aside. */
const lastReal = sql`(
  select m.direction::text || ':' || m.sender_type::text from ${schema.message} m
  where m.conversation_id = ${cv.id} and m.type not in ('note', 'reaction')
    and coalesce(m.content ->> 'via', '') <> 'phone_app_history'
  order by m.sent_at desc limit 1
)`;

/** When the newest real message was sent (the same message as lastReal). */
const lastRealAt = sql<string | null>`(
  select m.sent_at from ${schema.message} m
  where m.conversation_id = ${cv.id} and m.type not in ('note', 'reaction')
    and coalesce(m.content ->> 'via', '') <> 'phone_app_history'
  order by m.sent_at desc limit 1
)`;

/** The last time a teammate wrote to the customer (notes aside). */
const lastTeamReply = sql`(
  select max(p.sent_at) from ${schema.message} p
  where p.conversation_id = ${cv.id} and p.direction = 'outbound' and p.sender_type = 'user' and p.type <> 'note'
)`;

/** A hand-over note: marked ones carry content.handoff; older ones only say so in words. */
const isHandoffNote = (alias: string) =>
  sql.raw(
    `${alias}.type = 'note' and ${alias}.sender_type = 'ai_agent' and ((${alias}.content -> 'handoff') is not null or ${alias}.content ->> 'text' ~ ' handed this (chat|call) over:')`,
  );

/** The AI agent handed the chat over and no teammate has written to the customer since. */
const handoffPending = sql`exists (
  select 1 from ${schema.message} h
  where h.conversation_id = ${cv.id} and ${isHandoffNote("h")}
    and h.sent_at > coalesce(${lastTeamReply}, '-infinity'::timestamp)
)`;

/** The pending hand-over's reason ("billing question"), when there is one. */
const handoffReason = sql<string | null>`(
  select coalesce(h.content -> 'handoff' ->> 'reason',
    substring(h.content ->> 'text' from ' handed this (?:chat|call) over: ([^\n]*?)\\.?(?:\n|$)'))
  from ${schema.message} h
  where h.conversation_id = ${cv.id} and ${isHandoffNote("h")}
    and h.sent_at > coalesce(${lastTeamReply}, '-infinity'::timestamp)
  order by h.sent_at desc limit 1
)`;

/** When the pending hand-over happened. */
const handoffAt = sql<string | null>`(
  select max(h.sent_at) from ${schema.message} h
  where h.conversation_id = ${cv.id} and ${isHandoffNote("h")}
    and h.sent_at > coalesce(${lastTeamReply}, '-infinity'::timestamp)
)`;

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
