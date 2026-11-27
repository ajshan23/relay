import type { PlanExtras, PlanFeatures, PlanKey, PlanLimits } from "@relay/core/plans";
import { bigint, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { organization } from "./auth";

/** Business-wide rules for broadcasts. */
export type BroadcastRules = {
  /** At most this many marketing messages per person in 7 days, across broadcasts; null = no cap. */
  frequencyCap: number | null;
  /** Don't broadcast to people whose open chat is assigned to a teammate. */
  skipLiveChats: boolean;
};

export const defaultBroadcastRules: BroadcastRules = { frequencyCap: 2, skipLiveChats: true };

/** Business-wide catalogue settings. */
export type CatalogSettings = {
  /** ISO 4217 code new prices start in ("AED", "INR"). */
  currency: string;
};

/** One row per organization for settings that don't belong to a channel or branch. */
export const organizationSettings = pgTable("organization_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  broadcast: jsonb("broadcast").$type<Partial<BroadcastRules>>().notNull().default({}),
  catalog: jsonb("catalog").$type<Partial<CatalogSettings>>().notNull().default({}),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * How much file storage a business uses (every stored file, all branches, customers' files too) and
 * its limit. Kept as a running total so an upload can be checked in one atomic update; the nightly
 * file sweep recounts it from stored_file to correct any drift.
 */
export const storageUsage = pgTable("storage_usage", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  usedBytes: bigint("used_bytes", { mode: "number" }).notNull().default(0),
  /** Null: the default limit (plans set this later). */
  limitBytes: bigint("limit_bytes", { mode: "number" }),
  recountedAt: timestamp("recounted_at"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/**
 * A business's plan (see @relay/core plans.ts). One row per organization; set by the platform admin
 * until payments are built. New businesses start on the trial.
 */
export const organizationPlan = pgTable("organization_plan", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organization.id, { onDelete: "cascade" }),
  plan: text("plan").$type<PlanKey>().notNull().default("trial"),
  /** m, q or y: how often they pay (for the plan page; payments come later). */
  billingPeriod: text("billing_period").$type<"m" | "q" | "y">().notNull().default("m"),
  currency: text("currency").$type<"usd" | "aed" | "eur" | "gbp">().notNull().default("usd"),
  trialEndsAt: timestamp("trial_ends_at"),
  /** What's paid runs out on this day (plus a grace period); null: no end (complimentary). */
  paidUntil: timestamp("paid_until"),
  extras: jsonb("extras").$type<PlanExtras>().notNull().default({}),
  overrides: jsonb("overrides").$type<Partial<PlanLimits & PlanFeatures>>().notNull().default({}),
  note: text("note"),
  updatedByUserId: text("updated_by_user_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
