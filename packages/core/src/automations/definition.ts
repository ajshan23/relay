import { z } from "zod";

/*
 * An automation's definition: what is drafted in the editor and frozen on publish. A run is pinned to
 * the version it started on, so a definition never changes once published (later edits make a new one).
 *
 * The trigger is fixed at the top (node id "trigger", one "next" handle). Steps are nodes keyed by
 * immutable ids; edges connect a node's named handle to the next node. Layout is always automatic, so
 * no positions are stored. schemaVersion lets old drafts be migrated when the format changes.
 */

export const DEFINITION_SCHEMA_VERSION = 1;
export const TRIGGER_NODE_ID = "trigger";

export const triggerSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message_received"),
    /** any: every message; keyword: the message matches a keyword; first_message: their very first. */
    mode: z.enum(["any", "keyword", "first_message"]),
    keywords: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    match: z.enum(["exact", "contains"]).optional(),
  }),
  z.object({
    type: z.literal("ad_click"),
    /** Empty means any click-to-WhatsApp ad. */
    adIds: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  }),
  z.object({ type: z.literal("tag_added"), tagId: z.string().min(1) }),
  z.object({ type: z.literal("run_from_chat") }),
  z.object({
    /**
     * A meeting in the branch's Google Calendar that Relay didn't make (booked in Google itself),
     * run for each guest who is a contact (matched by email): when it's booked, moved to another
     * time, cancelled, or `minutesBefore` it starts.
     */
    type: z.literal("google_meeting"),
    event: z.enum(["booked", "rescheduled", "cancelled", "starts_soon"]),
    minutesBefore: z.number().int().min(5).max(10_080).optional(),
    /** Only meetings with a Google Meet link. Missing means yes. */
    meetOnly: z.boolean().optional(),
  }),
  z.object({
    /**
     * Another system (a website form, a shop, a CRM) sends data to the automation's own link
     * (automation_webhook); it runs for the person whose phone number is in it. Paths are like
     * "customer.phone". Loose here, so a half-filled draft can be saved; checked before publishing.
     */
    type: z.literal("webhook"),
    phonePath: z.string().trim().max(300).default(""),
    /** The country ("AE") of numbers written without a country code. */
    country: z
      .string()
      .regex(/^[A-Z]{2}$/)
      .optional(),
    /** Where the person's name is, for a new contact. */
    namePath: z.string().trim().max(300).optional(),
    /** Whether someone who isn't a contact yet is added. Missing means yes. */
    addContacts: z.boolean().optional(),
    /** What later steps use as {{webhook.<name>}}. */
    pick: z
      .array(z.object({ name: z.string().max(40), path: z.string().trim().max(300) }))
      .max(20)
      .default([]),
  }),
]);
export type Trigger = z.infer<typeof triggerSchema>;
export type WebhookTrigger = Extract<Trigger, { type: "webhook" }>;

/** Who may enter, and when a run stops early. Frozen with the version, like the steps. */
export const runRulesSchema = z.object({
  /** every_time; once per contact ever; or at most once per cooldownHours. */
  reentry: z.enum(["every_time", "once", "cooldown"]).default("every_time"),
  cooldownHours: z.number().int().min(1).max(8760).optional(),
  /** Don't start while the contact is already in another automation run. */
  skipIfInAnotherRun: z.boolean().default(true),
  /** Don't start when a team member is assigned to the chat. */
  skipIfAssigned: z.boolean().default(true),
  /** Stop when a team member writes in the chat. */
  stopOnAgentReply: z.boolean().default(true),
  /** Stop when the contact opts out. */
  stopOnOptOut: z.boolean().default(true),
  /**
   * Show "typing…" in the customer's WhatsApp for a moment before each message, like a person
   * would. Missing means on (no default here, so older versions keep their checksum).
   */
  typing: z.boolean().optional(),
});
export type RunRules = z.infer<typeof runRulesSchema>;
export const defaultRunRules: RunRules = runRulesSchema.parse({});

export const nodeIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,40}$/, "Node ids are short letters, digits, _ or -");

export const nodeSchema = z.object({
  id: nodeIdSchema,
  type: z.string().min(1),
  version: z.number().int().min(1),
  config: z.record(z.string(), z.unknown()),
});
export type AutomationNode = z.infer<typeof nodeSchema>;

export const edgeSchema = z.object({
  id: z.string().min(1).max(80),
  source: z.string().min(1),
  sourceHandle: z.string().min(1).max(80),
  target: z.string().min(1),
});
export type AutomationEdge = z.infer<typeof edgeSchema>;

export const definitionSchema = z.object({
  schemaVersion: z.literal(DEFINITION_SCHEMA_VERSION),
  trigger: triggerSchema,
  rules: runRulesSchema,
  nodes: z.array(nodeSchema).max(500),
  edges: z.array(edgeSchema).max(2000),
});
export type AutomationDefinition = z.infer<typeof definitionSchema>;

/** A fresh draft: a trigger and nothing else. */
export function emptyDefinition(
  trigger: Trigger = { type: "message_received", mode: "any" },
): AutomationDefinition {
  return { schemaVersion: DEFINITION_SCHEMA_VERSION, trigger, rules: defaultRunRules, nodes: [], edges: [] };
}

/**
 * Brings a stored definition (any older schemaVersion) to the current format. Pure; runs on read and
 * on publish. Add a branch here for each new schemaVersion, never edit an old one.
 */
export function migrateDefinition(raw: unknown): AutomationDefinition {
  const value = (raw ?? {}) as { schemaVersion?: number; rules?: unknown };
  if (value.schemaVersion !== DEFINITION_SCHEMA_VERSION)
    throw new Error(`Unsupported automation schemaVersion ${String(value.schemaVersion)}`);
  return definitionSchema.parse({ ...value, rules: value.rules ?? defaultRunRules });
}
