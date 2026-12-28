import type { AutomationDefinition, WebhookResult } from "@relay/core/automations";
import type { Tone } from "@relay/ui/components/tag";
import type { AutomationStatus, EditorOptions } from "./queries";

export const statusLabel: Record<AutomationStatus, string> = {
  draft: "Draft",
  live: "Live",
  paused: "Paused",
  archived: "Archived",
};
export const statusTone: Record<AutomationStatus, Tone> = {
  draft: "plain",
  live: "good",
  paused: "warning",
  archived: "plain",
};

export const runStatusLabel: Record<string, string> = {
  queued: "Starting",
  running: "Running",
  sleeping: "Waiting (timer)",
  waiting: "Waiting for a reply",
  completed: "Finished",
  failed: "Failed",
  cancelled: "Stopped",
};
export const runStatusTone: Record<string, Tone> = {
  queued: "primary",
  running: "primary",
  sleeping: "plain",
  waiting: "plain",
  completed: "good",
  failed: "danger",
  cancelled: "plain",
};

export const triggerLabels: Record<AutomationDefinition["trigger"]["type"], string> = {
  message_received: "A message arrives",
  ad_click: "Someone messages from an ad",
  tag_added: "A tag is added",
  run_from_chat: "A team member runs it from a chat",
  google_meeting: "A Google Meet meeting",
  webhook: "A webhook arrives",
};

/** What became of a request to an automation's link, and what to do about it. */
export const webhookResultWords: Record<WebhookResult, { label: string; tone: Tone; help: string }> = {
  received: { label: "Starting", tone: "primary", help: "Relay has it and is about to start." },
  started: { label: "Started", tone: "good", help: "The automation started for this person." },
  not_published: {
    label: "Not published yet",
    tone: "plain",
    help: "It arrived fine. Publish the automation, and the next one starts it.",
  },
  paused: { label: "Paused", tone: "plain", help: "The automation is paused, so nothing started." },
  other_start: {
    label: "Not published yet",
    tone: "plain",
    help: "The published version starts another way. Publish your changes to start from this link.",
  },
  repeat: {
    label: "Sent twice",
    tone: "plain",
    help: "The same event had already arrived, so it didn't start again.",
  },
  no_phone: {
    label: "No phone number",
    tone: "warning",
    help: "There was nothing where the phone number should be. Check that place in the trigger.",
  },
  bad_phone: {
    label: "Phone number not clear",
    tone: "warning",
    help: "The number couldn't be read. Send it with its country code, or choose the country in the trigger.",
  },
  not_a_contact: {
    label: "Not a contact",
    tone: "plain",
    help: "This person isn't a contact, and adding new people is switched off in the trigger.",
  },
  number_unavailable: {
    label: "Channel not connected",
    tone: "danger",
    help: "The WhatsApp number this runs on isn't connected right now.",
  },
  no_chat: { label: "No chat", tone: "warning", help: "A chat with this person couldn't be opened." },
  chat_in_automation: {
    label: "Already in an automation",
    tone: "plain",
    help: "Another automation was running in their chat.",
  },
  chat_assigned: {
    label: "With your team",
    tone: "plain",
    help: "A team member has this chat. You can change that in the automation's settings.",
  },
  in_another_run: {
    label: "Already in an automation",
    tone: "plain",
    help: "They were in another automation. You can change that in the automation's settings.",
  },
  already_entered: {
    label: "Went through before",
    tone: "plain",
    help: "The settings say once per person, and they already went through it.",
  },
  cooldown: {
    label: "Too soon again",
    tone: "plain",
    help: "They went through it a short time ago. You can change the time in the settings.",
  },
  wrong_header: {
    label: "Refused",
    tone: "danger",
    help: "The secret header was missing or wrong, so Relay didn't take it.",
  },
  unreadable: {
    label: "Couldn't be read",
    tone: "danger",
    help: "It was empty, or not JSON or form fields.",
  },
  too_big: { label: "Too big", tone: "danger", help: "Relay takes at most 256 KB at a time." },
  failed: {
    label: "Didn't work",
    tone: "danger",
    help: "Something went wrong at Relay. It's tried again for a short while.",
  },
  answered: { label: "Arrived", tone: "good", help: "The automation was waiting for this and carried on." },
  early: {
    label: "Nobody waiting yet",
    tone: "plain",
    help: "No automation was waiting for this. It still counts if one that's already running gets to the step.",
  },
  no_match: {
    label: "Can't tell who it's for",
    tone: "warning",
    help: "The value that says which customer it's for wasn't in it. Check that place in the step.",
  },
  ended: { label: "Too late", tone: "plain", help: "This customer's automation had already ended." },
  test: { label: "Test", tone: "plain", help: "It came in on the step's test address." },
};

export const meetingEventLabels = {
  booked: "Is booked",
  rescheduled: "Is moved to another time",
  cancelled: "Is cancelled",
  starts_soon: "Is about to start",
} as const;

/** "30 minutes", "2 hours", "1 day". */
export function minutesLabel(m: number): string {
  if (m % 1440 === 0) return m === 1440 ? "1 day" : `${m / 1440} days`;
  if (m % 60 === 0) return m === 60 ? "1 hour" : `${m / 60} hours`;
  return `${m} minutes`;
}

export function triggerSummary(def: AutomationDefinition, options?: EditorOptions): string {
  const t = def.trigger;
  if (t.type === "message_received") {
    if (t.mode === "any") return "Any message";
    if (t.mode === "first_message") return "Their very first message";
    const kw = (t.keywords ?? []).map((k) => `“${k}”`).join(", ");
    return kw ? `Message ${t.match === "contains" ? "contains" : "is"} ${kw}` : "Add keywords";
  }
  if (t.type === "ad_click")
    return t.adIds?.length ? `Ads ${t.adIds.join(", ")}` : "Any click-to-WhatsApp ad";
  if (t.type === "tag_added") {
    const tag = options?.tags.find((x) => x.id === t.tagId);
    return tag ? `Tag “${tag.name}” added` : "Pick a tag";
  }
  if (t.type === "google_meeting") {
    if (t.event === "starts_soon")
      return t.minutesBefore ? `${minutesLabel(t.minutesBefore)} before a meeting` : "Pick how long before";
    return `A meeting ${meetingEventLabels[t.event].toLowerCase()}`;
  }
  if (t.type === "webhook")
    return t.phonePath ? "Another system sends data" : "Copy its link and send a test";
  return "Started from a chat by a team member";
}

export function when(d: string | Date | null | undefined): string {
  if (!d) return "—";
  const date = new Date(d);
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function took(from: string, to: string | null): string {
  if (!to) return "—";
  const ms = new Date(to).getTime() - new Date(from).getTime();
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)} h`;
  return `${(ms / 86_400_000).toFixed(1)} days`;
}
