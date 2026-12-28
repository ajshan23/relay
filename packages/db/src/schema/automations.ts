import type { AutomationDefinition, WebhookResult } from "@relay/core/automations";
import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgEnum, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { organization, user } from "./auth";
import { branch } from "./branches";
import { channelAccount } from "./channels";

/*
 * Automations: one trigger on one number of one branch, then steps. The editor changes only `draft`;
 * publishing validates it and freezes a numbered automation_version that runs are pinned to, so a run
 * that is waiting for a reply finishes on the steps it started with.
 *
 * Runs themselves live in Kairos (schema "kairos", labelled with the automation id), not here.
 * The routing columns copy the live version's trigger so the worker finds candidates with an index
 * instead of reading every definition.
 */

export const automationStatus = pgEnum("automation_status", ["draft", "live", "paused", "archived"]);

export const automation = pgTable(
  "automation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    /** The ready-made automation it was made from (see starters in @relay/core/automations). */
    starterId: text("starter_id"),
    /** The WhatsApp number the trigger listens on; every step sends from it. */
    channelAccountId: text("channel_account_id").references(() => channelAccount.id, {
      onDelete: "set null",
    }),
    status: automationStatus("status").notNull().default("draft"),
    draft: jsonb("draft").$type<AutomationDefinition>().notNull(),
    /** Bumped by every draft save; a save with an older revision is refused (two editors). */
    draftRevision: integer("draft_revision").notNull().default(1),
    liveVersionId: text("live_version_id"),
    /** From the live version, for routing: message_received | ad_click | tag_added | run_from_chat | webhook… */
    triggerType: text("trigger_type"),
    /** From the live version: keyword, first message… (higher wins when two match one message). */
    priority: integer("priority").notNull().default(0),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    updatedByUserId: text("updated_by_user_id").references(() => user.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("automation_branch_idx").on(t.organizationId, t.branchId, t.updatedAt),
    // The router's lookup: live automations of one number and trigger kind.
    index("automation_route_idx").on(t.channelAccountId, t.triggerType, t.status),
  ],
);

export const automationVersion = pgTable(
  "automation_version",
  {
    id: text("id").primaryKey(),
    automationId: text("automation_id")
      .notNull()
      .references(() => automation.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    definition: jsonb("definition").$type<AutomationDefinition>().notNull(),
    /** sha256 of the definition, to tell whether the draft has unpublished changes. */
    checksum: text("checksum").notNull(),
    publishedByUserId: text("published_by_user_id").references(() => user.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("automation_version_number_uidx").on(t.automationId, t.number)],
);

/**
 * A key for a business's own system, used by "Call an API" steps. Steps hold only its id, so the key is
 * never in a draft, a version or a run. It's sent only to the website it was saved for (`origin`).
 */
export const savedApiKey = pgTable(
  "saved_api_key",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    branchId: text("branch_id")
      .notNull()
      .references(() => branch.id, { onDelete: "cascade" }),
    /** What people call it: "Shopify", "Our CRM". */
    name: text("name").notNull(),
    /** scheme + host, like https://api.example.com. */
    origin: text("origin").notNull(),
    /** The header it goes in, usually Authorization. */
    header: text("header").notNull(),
    /** encryptSecret({ value }). */
    secret: text("secret").notNull(),
    /** Its last four characters, to tell keys apart. */
    hint: text("hint").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [index("saved_api_key_branch_idx").on(t.organizationId, t.branchId)],
);

/**
 * An automation's own link, WEB_URL/webhooks/in/<secret>, that other systems send data to. One per
 * automation and not part of a version: a new link (or header) counts at once, also for what is live.
 */
export const automationWebhook = pgTable(
  "automation_webhook",
  {
    automationId: text("automation_id")
      .primaryKey()
      .references(() => automation.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** sha256 of the secret, to find the automation. */
    secretHash: text("secret_hash").notNull(),
    /** encryptSecret({ value }): the secret, to show the link again to people who edit automations. */
    secret: text("secret").notNull(),
    /** A header every request must carry, when set. */
    headerName: text("header_name"),
    /** encryptSecret({ value }) */
    headerSecret: text("header_secret"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("automation_webhook_secret_uidx").on(t.secretHash)],
);

/**
 * What came in on an automation's link and what became of it. Kept for a week, and the data itself only
 * for the newest ones (webhookLimits), because it holds customers' details.
 */
export const webhookRequest = pgTable(
  "webhook_request",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    automationId: text("automation_id")
      .notNull()
      .references(() => automation.id, { onDelete: "cascade" }),
    /** The "Wait for a webhook" step it was sent to; null for data that starts the automation. */
    waitName: text("wait_name"),
    data: jsonb("data").$type<unknown>(),
    /** "id:<the sender's event id>" or "data:<sha256>", to notice the same event sent twice. */
    eventKey: text("event_key"),
    result: text("result").$type<WebhookResult>().notNull(),
    contactId: text("contact_id"),
    runId: text("run_id"),
    receivedAt: timestamp("received_at").notNull().defaultNow(),
  },
  (t) => [
    // Newest first in the log. Ids sort by time.
    index("webhook_request_automation_idx").on(t.automationId, t.id),
    index("webhook_request_event_idx").on(t.automationId, t.eventKey),
    // The few that still have their data.
    index("webhook_request_data_idx").on(t.automationId, t.id).where(sql`${t.data} is not null`),
  ],
);

/**
 * A "Send link button" link: the button opens WEB_URL/l/<code>, which counts the tap and forwards to
 * `url`. One row per sent message, so a tap is tied to the run and step that sent it.
 */
export const trackedLink = pgTable(
  "tracked_link",
  {
    id: text("id").primaryKey(),
    /** The short, unguessable part of the link. */
    code: text("code").notNull(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    messageId: text("message_id"),
    automationId: text("automation_id").references(() => automation.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    /** "runId:node#visit": the step that sent it (the scope of its link.tapped event). */
    stepKey: text("step_key").notNull(),
    /** Where a tap goes (variables already filled in). */
    url: text("url").notNull(),
    firstTappedAt: timestamp("first_tapped_at"),
    tapCount: integer("tap_count").notNull().default(0),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tracked_link_code_uidx").on(t.code),
    // One link per sent message: a retried step finds the link it already made.
    uniqueIndex("tracked_link_step_uidx").on(t.stepKey),
    index("tracked_link_run_idx").on(t.runId),
  ],
);
