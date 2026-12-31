import type { PushSettings } from "@relay/core/push";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { session, user } from "./auth";

/**
 * A phone with the Relay app that gets notifications. It belongs to the sign-in on that phone, so signing out,
 * a password reset or being signed out from elsewhere ends its notifications too.
 */
export const pushDevice = pgTable(
  "push_device",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => session.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** Where Expo delivers: "ExponentPushToken[…]". One phone has one. */
    token: text("token").notNull(),
    platform: text("platform").$type<"ios" | "android">().notNull(),
    /** What this phone wants to hear (each phone its own). */
    settings: jsonb("settings").$type<PushSettings>().notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("push_device_session_uidx").on(t.sessionId),
    uniqueIndex("push_device_token_uidx").on(t.token),
    index("push_device_user_idx").on(t.userId),
  ],
);
