/*
 * Names shared by the API (which starts and stops runs) and the worker (which runs them on Kairos).
 * Bump a version only together with keeping the old handler registered until its runs drain.
 */

export const automationWorkflows = {
  /** One per inbound event, serial per chat: hands a reply to the waiting run, or starts an automation. */
  router: { name: "relay.route", version: 1 },
  /** One per automation run: walks the pinned version's steps. */
  run: { name: "relay.automation", version: 1 },
} as const;

/** Kairos event keys. */
export const automationEvents = {
  messageReceived: "message.received",
  /** A tap on a "Send link button" link (scope: the step's key; only the first tap counts). */
  linkTapped: "link.tapped",
  /** Data for a "Wait for a webhook" step (scope: ../webhook-answer). */
  webhookAnswered: "webhook.answered",
} as const;

/** What an automation run starts with. */
export type AutomationRunInput = {
  automationId: string;
  versionId: string;
  organizationId: string;
  branchId: string;
  channelAccountId: string;
  conversationId: string;
  contactId: string;
  trigger: {
    /** "button": the customer tapped a button from an earlier run of this automation (see startAt). */
    /** "meeting": a Google Calendar meeting (meetingId) was booked, moved, cancelled or is about to start. */
    /** "webhook": another system sent data to the automation's link (requestId, data). */
    kind: "message" | "tag" | "manual" | "button" | "meeting" | "webhook";
    messageId?: string;
    text?: string;
    adId?: string | null;
    tagId?: string;
    startedByUserId?: string;
    meetingId?: string;
    meetingEvent?: "booked" | "rescheduled" | "cancelled" | "starts_soon";
    /** The stored request (webhook_request) it started from. */
    requestId?: string;
    /** {{webhook.<name>}}; also set on a test run, from the last request that came in. */
    data?: Record<string, string | number | null>;
  };
  /**
   * Show "typing…" and pause before each message (the rule, frozen when the run starts). Runs that
   * started before this existed don't have it, so their recorded steps replay unchanged.
   */
  typing?: boolean;
  /**
   * A tap on an older button of this automation (still on the customer's screen) jumps to that
   * choice. Frozen at start like `typing`, so runs from before this replay unchanged.
   */
  followTaps?: boolean;
  /** Start at this choice's exit instead of the trigger (a tap on a button from an ended run). */
  startAt?: { node: string; handle: string; value: string; saveAs?: string };
};

/**
 * How long "typing…" shows before a message: long enough to be seen, short enough not to keep anyone
 * waiting: 0.6 s for a short line, up to 1.8 s for a long message. Photos and files without a caption
 * take 0.9 s.
 */
export function typingPauseMs(text: string): number {
  const n = text.trim().length;
  if (!n) return 900;
  return Math.round(Math.min(1_800, Math.max(600, 400 + n * 15)));
}

/** Labels on every automation run (searchable in Kairos and by the API). */
export type AutomationRunLabels = {
  automationId: string;
  versionId: string;
  contactId: string;
  conversationId: string;
  stopOnAgentReply: boolean;
  stopOnOptOut: boolean;
  test?: boolean;
  /** The request a webhook run started from. */
  requestId?: string;
};

/** The payload of a message.received event. */
export type InboundEventPayload = {
  messageId: string;
  organizationId: string;
  branchId: string | null;
  channelAccountId: string;
  conversationId: string;
  contactId: string;
  type: string;
  text: string;
  /** A tap on one of our reply buttons or list rows. */
  reply: { id: string; title: string } | null;
  adId: string | null;
  optOut: "stop" | "start" | null;
  /** When the customer sent it (WhatsApp's time, to the second); missing on older events. */
  sentAt?: string;
  /** A shared location (missing on events from before locations were read). */
  location?: { latitude: number; longitude: number; name: string | null; address: string | null } | null;
  /** An email: whether the AI agent may answer it itself, or only write a draft (channels' agentMayAnswer). */
  email?: "answer" | "draft";
  /** An email that starts a new thread, not a reply to one of ours or theirs. */
  newTopic?: boolean;
};

/** The payload of a link.tapped event. */
export type LinkTappedPayload = { linkId: string; at: string };

/** Limits of an automation's own link. */
export const webhookLimits = {
  bytes: 256 * 1024,
  perMinute: 300,
  /** Two requests with the same data this close together are one event sent twice. */
  sameDataSeconds: 60,
  /** Requests are kept this long, and what was in them for the newest ones only. */
  keepDays: 7,
  keepData: 200,
} as const;

/** What became of a request to an automation's link (webhook_request.result). */
export const webhookResults = [
  /** Stored, and waiting for the worker. */
  "received",
  "started",
  "not_published",
  "paused",
  /** The published version starts another way. */
  "other_start",
  /** The same event again. */
  "repeat",
  "no_phone",
  "bad_phone",
  /** Not a contact, and adding people is switched off. */
  "not_a_contact",
  "number_unavailable",
  "no_chat",
  "chat_in_automation",
  "chat_assigned",
  "in_another_run",
  "already_entered",
  "cooldown",
  "wrong_header",
  "unreadable",
  "too_big",
  "failed",
  /** For a "Wait for a webhook" step: the run went on with it. */
  "answered",
  /** The run hasn't come to the step yet; it counts when it does. */
  "early",
  /** The value that says who it's for wasn't in it. */
  "no_match",
  /** That customer's run had already ended. */
  "ended",
  /** Sent to a step's test address. */
  "test",
] as const;
export type WebhookResult = (typeof webhookResults)[number];
