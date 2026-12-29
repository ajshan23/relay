import { z } from "zod";

/*
 * Website chat: the chat button a business puts on its own website. Shared by the API, the worker, the
 * settings screen and the chat window visitors see (so nothing here may need a server).
 */

/** How the chat looks and what it asks: kept in channel_account.provider_meta. */
export type WebchatSettings = {
  /** Websites the chat may open on: "lumenclinics.com" covers www. and every other subdomain. */
  sites: string[];
  /** The button's and the visitor's bubbles' colour. */
  colour: string;
  side: "right" | "left";
  /** The first line in an empty chat. */
  greeting: string;
  /** Under the name: when to expect an answer. */
  note: string;
  /** Things to tap instead of typing the first message. */
  questions: string[];
  /** What a visitor is asked for before the first message. */
  ask: { name: Ask; email: Ask; phone: Ask };
};
export type Ask = "no" | "optional" | "required";

/** What Relay notes about where the button was seen (same place, never sent by the settings screen). */
export type WebchatSeen = { seenOn?: string; seenAt?: string };

export const webchatLimits = {
  sites: 10,
  questions: 4,
  /** Chats one business can have switched on. */
  perBusiness: 20,
  messageChars: 2_000,
  fileBytes: 10 * 1024 * 1024,
  /** Messages shown when the window opens, and per "earlier messages". */
  page: 40,
  /** How much one visitor, one address and one website chat can send. */
  visitorMinute: 12,
  visitorDay: 200,
  addressMinute: 40,
  addressDay: 1_000,
  newChatsPerAddressHour: 20,
  channelDay: 10_000,
  filesPerVisitorHour: 15,
  filesPerAddressHour: 40,
} as const;

export const webchatDefaults: Omit<WebchatSettings, "sites"> = {
  colour: "#6941c6",
  side: "right",
  greeting: "Hi! How can we help?",
  note: "We usually reply in a few minutes",
  questions: [],
  ask: { name: "no", email: "no", phone: "no" },
};

/**
 * "https://www.LumenClinics.com/contact" → "lumenclinics.com". Null when it isn't a website. A port is
 * kept only for localhost, where people try things out.
 */
export function siteOf(value: string): string | null {
  const typed = value.trim().toLowerCase();
  if (!typed) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(typed) ? typed : `https://${typed}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.replace(/\.$/, "");
  if (host === "localhost" || host === "127.0.0.1") return url.host;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host)) return null;
  return host.replace(/^www\./, "");
}

/** Whether a page at `origin` ("https://shop.lumenclinics.com") may show this chat. */
export function siteAllowed(sites: string[], origin: string): boolean {
  const site = siteOf(origin);
  return !!site && sites.some((s) => site === s || site.endsWith(`.${s}`));
}

const ask = z.enum(["no", "optional", "required"]);
const site = z.string().transform((v, c) => {
  const s = siteOf(v);
  if (!s) c.addIssue({ code: "custom", message: `“${v.trim().slice(0, 60)}” isn't a website address.` });
  return s ?? "";
});

/** What the settings screen saves: only what it sends changes. */
export const webchatPatch = z
  .object({
    name: z.string().trim().min(1, "Give the chat a name").max(60),
    sites: z
      .array(site)
      .min(1, "Add the website the chat goes on")
      .max(webchatLimits.sites, `Add at most ${webchatLimits.sites} websites`)
      .transform((all) => [...new Set(all)]),
    colour: z.string().regex(/^#[0-9a-f]{6}$/i, "Pick a colour"),
    side: z.enum(["right", "left"]),
    greeting: z.string().trim().max(300),
    note: z.string().trim().max(80),
    questions: z
      .array(z.string().trim().max(80))
      .max(webchatLimits.questions)
      .transform((all) => [...new Set(all.filter(Boolean))]),
    ask: z.object({ name: ask, email: ask, phone: ask }),
  })
  .partial();
export type WebchatPatch = z.input<typeof webchatPatch>;

export function webchatSettings(meta: Record<string, unknown> | null | undefined): WebchatSettings {
  const m = (meta ?? {}) as Partial<WebchatSettings>;
  return {
    sites: m.sites ?? [],
    colour: m.colour ?? webchatDefaults.colour,
    side: m.side ?? webchatDefaults.side,
    greeting: m.greeting ?? webchatDefaults.greeting,
    note: m.note ?? webchatDefaults.note,
    questions: m.questions ?? webchatDefaults.questions,
    ask: { ...webchatDefaults.ask, ...m.ask },
  };
}

/** Black or white, whichever is easier to read on the colour (WCAG contrast). */
export function textOn(colour: string): "#ffffff" | "#100f0f" {
  const part = (at: number) => {
    const v = Number.parseInt(colour.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5);
  return 1.05 / (light + 0.05) >= (light + 0.05) / 0.0545 ? "#ffffff" : "#100f0f";
}

// ------------------------------------------------------------------ what the chat window gets

/** A choice to tap. `id` goes back as it is. */
export type WebchatOption = { id: string; title: string; description?: string };
export type WebchatFile = {
  kind: "image" | "video" | "audio" | "document";
  url: string | null;
  /** A small picture of it. */
  preview?: string | null;
  name: string;
  size: number | null;
  width?: number | null;
  height?: number | null;
};

/** One message as a visitor sees it: nothing about how it came to be. */
export type WebchatMessage = {
  id: string;
  /** The id the visitor's own browser gave it. */
  clientId?: string;
  from: "visitor" | "business";
  /** Set when the AI agent wrote it. */
  agent?: string;
  at: string;
  text?: string;
  file?: WebchatFile;
  options?: WebchatOption[];
  /** Cards to swipe through: an item with its photo and buttons. */
  cards?: { photo: string | null; text: string; options: WebchatOption[] }[];
  link?: { title: string; url: string };
};

export type WebchatOpen = {
  token: string;
  name: string;
  logo: string | null;
  /** The AI agent that answers here now, if one does. */
  agent: string | null;
  colour: string;
  greeting: string;
  note: string;
  questions: string[];
  /** Null once they have written: they're asked only before the first message. */
  ask: WebchatSettings["ask"] | null;
  messages: WebchatMessage[];
  /** There are older messages than these. */
  more: boolean;
  /** The visitor's newest message the business has seen. */
  seenId: string | null;
};

// ------------------------------------------------------------------ telling the window something happened

export type WebchatEvent =
  /** There is something new to load. */
  | { type: "message" }
  /** The business is typing, or read what the visitor wrote. */
  | { type: "typing" }
  | { type: "read" };

/** The Redis channel one visitor's open windows listen on. */
export const webchatChannel = (visitorId: string) => `relay:web:${visitorId}`;
/** Set while a visitor has the chat (or a page with it) open. */
export const webchatOnlineKey = (visitorId: string) => `relay:web:online:${visitorId}`;
export const WEBCHAT_HEARTBEAT_MS = 25_000;
export const WEBCHAT_ONLINE_S = 60;

// Message ids on this channel. The visitor is part of their own messages' ids, so "read" and "typing"
// can find their window from the message alone.
export const webchatInboundId = (visitorId: string, clientId: string) => `${visitorId}:${clientId}`;
export const webchatOutboundId = (messageId: string) => `relay:${messageId}`;
export function readWebchatInboundId(externalId: string): { visitorId: string; clientId: string } | null {
  const m = /^(v[0-9a-z]{26}):([\w-]{8,40})$/.exec(externalId);
  return m ? { visitorId: m[1] as string, clientId: m[2] as string } : null;
}

/** A visitor's message as the API stores it, before the worker works through it like any webhook. */
export type WebchatPayload = {
  object: "webchat";
  account: string;
  visitor: { id: string; name: string | null; email: string | null; phone: string | null };
  message: { id: string; at: string } & (
    | { type: "text"; text: string }
    | { type: "tap"; list: boolean; option: WebchatOption; replyTo: string }
    | {
        type: "image" | "document";
        caption: string | null;
        file: { id: string; mimeType: string; sha256: string; name: string };
      }
  );
  /** The page they wrote from. */
  page: { url: string; title: string | null } | null;
};
