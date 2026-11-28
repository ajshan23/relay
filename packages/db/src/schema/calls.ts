import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { organization, user } from "./auth";
import { branch } from "./branches";
import { channelAccount } from "./channels";
import { contact, conversation, message, messageDirection } from "./messaging";

/**
 * ringing: waiting for someone to pick up; connecting: a teammate clicked Answer and we are handing
 * their browser's answer to the channel; active: talking; ended: hung up after talking; missed: nobody
 * picked up; rejected: a teammate declined; failed: the channel or the connection failed.
 */
export const callStatus = pgEnum("call_status", [
  "ringing",
  "connecting",
  "active",
  "ended",
  "missed",
  "rejected",
  "failed",
]);

/**
 * A voice call on a channel (WhatsApp Calling). The audio flows between the answering teammate's
 * browser and the channel; Relay keeps who called, who answered and how it ended. Each call also has a
 * `call` message in its conversation, so it shows in the chat.
 */
export const call = pgTable(
  "call",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    channelAccountId: text("channel_account_id")
      .notNull()
      .references(() => channelAccount.id, { onDelete: "cascade" }),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversation.id, { onDelete: "cascade" }),
    contactId: text("contact_id").references(() => contact.id, { onDelete: "set null" }),
    /** The call's entry in the chat. */
    messageId: text("message_id").references(() => message.id, { onDelete: "set null" }),
    /** The provider's call id (WhatsApp wacid). Unique per channel, which deduplicates repeated webhooks. */
    externalId: text("external_id").notNull(),
    /** inbound: the customer called; outbound: we called them. */
    direction: messageDirection("direction").notNull(),
    status: callStatus("status").notNull(),
    /** The customer's connection details (SDP offer), until the call is answered or over. */
    offerSdp: text("offer_sdp"),
    /** A call we placed: the customer's answer (SDP) once they pick up, for the caller's browser. */
    answerSdp: text("answer_sdp"),
    /** Who placed a call to the customer. */
    placedByUserId: text("placed_by_user_id").references(() => user.id, { onDelete: "set null" }),
    answeredByUserId: text("answered_by_user_id").references(() => user.id, { onDelete: "set null" }),
    /** The AI agent that answered it, when one did. No foreign key: agents.ts imports messaging. */
    answeredByAgentId: text("answered_by_agent_id"),
    answeredAt: timestamp("answered_at"),
    /** The teammate who declined or hung up, when it was us. */
    endedByUserId: text("ended_by_user_id").references(() => user.id, { onDelete: "set null" }),
    /** When the channel rang (the customer's call reached us). */
    ringingAt: timestamp("ringing_at").notNull(),
    /** When the talking started and ended, as the channel reports it. */
    startedAt: timestamp("started_at"),
    endedAt: timestamp("ended_at"),
    durationSec: integer("duration_sec"),
    error: jsonb("error").$type<Record<string, unknown>>(),
    /** We asked WhatsApp to record and transcribe it (the number's setting at the time). */
    recordingRequested: boolean("recording_requested").notNull().default(false),
    /** WhatsApp's transcript, trimmed (see @relay/channels parseCallTranscript). */
    transcript: jsonb("transcript").$type<{
      text: string;
      language: string | null;
      durationSec: number | null;
      lines: { speaker: "business" | "customer"; start: number; end: number; text: string }[];
    }>(),
    /** A short AI summary of the call, with next steps. */
    summary: jsonb("summary").$type<{ text: string; nextSteps: string[]; model: string; at: string }>(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("call_account_external_uidx").on(t.channelAccountId, t.externalId),
    index("call_conversation_idx").on(t.conversationId, t.ringingAt),
    index("call_branch_ringing_idx").on(t.branchId, t.ringingAt),
    // Calls still waiting or talking, for the browser to pick up after a reload.
    index("call_live_idx")
      .on(t.organizationId)
      .where(sql`${t.status} in ('ringing', 'connecting', 'active')`),
  ],
);
