import type { FirstDayEmail } from "@relay/core/first-day";
import { index, integer, pgEnum, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { organization, user } from "./auth";

export const emailStatus = pgEnum("email_status", ["queued", "sent", "failed"]);

/**
 * One row per email Relay sends: what, to whom, and what happened. The body and its data
 * (codes, reset links) are never stored here; they live only in the queue until sent.
 */
export const emailLog = pgTable(
  "email_log",
  {
    id: text("id").primaryKey(),
    /** The catalog entry, for example "verify-code" or "team-invitation". */
    kind: text("kind").notNull(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    status: emailStatus("status").notNull().default("queued"),
    /** "resend", or "log" in local development without a key. */
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    attempts: integer("attempts").notNull().default(0),
    /** The last error, in the provider's words. */
    error: text("error"),
    /** Optional links back, for support and per-business history. */
    userId: text("user_id"),
    organizationId: text("organization_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    sentAt: timestamp("sent_at"),
  },
  (t) => [
    index("email_log_to_idx").on(t.to, t.createdAt),
    index("email_log_status_idx").on(t.status, t.createdAt),
    index("email_log_org_idx").on(t.organizationId, t.createdAt),
  ],
);

/** Relay users who don't want its tips and reports. Codes, resets and invitations still reach them. */
export const emailOptOut = pgTable("email_opt_out", {
  userId: text("user_id")
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** The first-day emails a business got. Written before one is queued, so each goes to a person once, ever. */
export const firstDayEmail = pgTable(
  "first_day_email",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").$type<FirstDayEmail>().notNull(),
    at: timestamp("at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.userId, t.kind] })],
);
