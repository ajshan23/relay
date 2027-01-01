/** What the inbox API returns (/api/conversations, /api/uploads, /api/events), for the web app and the phone app. */

export type InboxView =
  | "open"
  | "needs_you"
  | "ai"
  | "mine"
  | "unassigned"
  | "mentions"
  | "snoozed"
  | "closed";

/**
 * Who has an open direct chat: "ai" (an AI agent is answering it), "needs_you" (the customer is waiting
 * for a person) or "done" (the AI agent answered and finished). Null for groups, closed chats and the rest.
 */
export type AiState = "ai" | "needs_you" | "done" | null;

export type Preview = {
  type: string;
  text: string | null;
  direction: "inbound" | "outbound";
  senderName: string | null;
};

export type Person = { id: string; name: string; image: string | null };

export type ConversationRow = {
  id: string;
  kind: "direct" | "group";
  status: "open" | "closed";
  title: string;
  branchId: string | null;
  channelId: string;
  channelType: string;
  channelName: string;
  phone: string | null;
  groupStatus: string | null;
  participantCount: number | null;
  assignee: Person | null;
  preview: Preview | null;
  activityAt: string;
  windowExpiresAt: string | null;
  windowOpen: boolean;
  snoozedUntil: string | null;
  unreadCount: number;
  aiState: AiState;
  /** The AI agent answering it now (aiState "ai"). */
  aiAgent: { name: string } | null;
};

export type ConversationPage = { conversations: ConversationRow[]; nextCursor: string | null };

export type Counts = {
  open: number;
  /** Open chats where the customer is waiting for a person. */
  needs_you: number;
  /** Open chats an AI agent is answering. */
  ai: number;
  mine: number;
  unassigned: number;
  /** Conversations where you were @mentioned in a note and haven't looked yet. */
  mentions: number;
  snoozed: number;
  closed: number;
  /** Open chats with something you haven't read. */
  unread: number;
  /** The same, for each channel that has any. */
  unreadByChannel?: Record<string, number>;
  /** They see only some of this branch's chats (their own, or some numbers). */
  partial?: boolean;
};

export type MediaKind = "image" | "video" | "audio" | "document" | "sticker";

export type ConversationDetail = {
  conversation: {
    id: string;
    kind: "direct" | "group";
    status: "open" | "closed";
    title: string;
    createdAt: string;
    lastMessageAt: string | null;
    lastInboundAt: string | null;
    windowExpiresAt: string | null;
    windowOpen: boolean;
    /** Hidden from the open lists until then; null when not snoozed. */
    snoozedUntil: string | null;
    /** When you last looked before now. */
    myLastReadAt: string | null;
  };
  channel: {
    id: string;
    type: string;
    name: string;
    phone: string | null;
    status: string;
    /** Voice calls are on for this number, and this is a chat with one person. */
    calling?: boolean;
  };
  capabilities: {
    replyWindowHours: number | null;
    maxTextLength: number;
    media: Record<MediaKind, { maxBytes: number; mimeTypes: string[] }>;
    outboundTypes: string[];
    reactions: boolean;
    templates: boolean;
  } | null;
  branch: { id: string; name: string } | null;
  assignee: Person | null;
  contact: {
    id: string;
    name: string | null;
    createdAt: string;
    tagIds: string[];
    identities: {
      id: string;
      channelType: string;
      phone: string | null;
      username: string | null;
      profileName: string | null;
    }[];
  } | null;
  group: {
    id: string;
    subject: string | null;
    description: string | null;
    status: string;
    participantCount: number;
    joinApprovalMode: string | null;
    participants: {
      identityId: string;
      name: string | null;
      phone: string | null;
      status: "active" | "left" | "removed";
      joinedAt: string | null;
      leftAt: string | null;
    }[];
  } | null;
  /** Website chat only: whether they still have the page open (null: unknown), and where they wrote from. */
  visitor?: { online: boolean | null; page: { url: string; title: string | null } | null } | null;
  canWork: boolean;
  /** Can give it to someone else, close and snooze it. */
  canAssign?: boolean;
  /** Can write internal notes. */
  canNote?: boolean;
};

export type MessageStatus =
  | "queued"
  | "sending"
  | "accepted"
  | "sent"
  | "delivered"
  | "read"
  | "played"
  | "failed"
  | "received";

export type Attachment = {
  id: string;
  kind: string;
  mimeType: string | null;
  fileName: string | null;
  sizeBytes: number | null;
  status: "pending" | "stored" | "failed";
  url: string;
  /** A small preview exists at `${url}?preview=1`. */
  hasPreview?: boolean;
  width?: number | null;
  height?: number | null;
  /** An email's file: its place in the email, to match inline pictures (cid:). */
  emailRef?: string;
};

export type Message = {
  id: string;
  direction: "inbound" | "outbound";
  senderType: string;
  sender: { kind: string; id: string | null; name: string | null };
  type: string;
  content: Record<string, unknown>;
  status: MessageStatus;
  error: { reason?: string; message?: string; errors?: { message?: string; code?: number }[] } | null;
  sentAt: string;
  deliveredAt: string | null;
  readAt: string | null;
  attachments: Attachment[];
  /** One per person; `mine` is the business's own (one per message, shared by the team). */
  reactions: { emoji: string; by: string | null; mine?: boolean }[];
  replyTo: (Preview & { id: string }) | null;
  receipts: { delivered: number; read: number } | null;
  /** Starred by the team. */
  starred?: boolean;
  /** Sent on from another chat, by us or by the customer. */
  forwarded?: boolean;
  /** Set on messages shown before the server confirmed them. */
  pending?: boolean;
};

export type MessagePage = { messages: Message[]; nextBefore: string | null };

export type Upload = {
  id: string;
  kind: MediaKind;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  url: string;
  /** A voice note recorded in Relay (converted to WhatsApp's voice format). */
  voice?: boolean;
  seconds?: number | null;
};

export type ChannelSummary = {
  id: string;
  type: string;
  displayName: string;
  displayPhone: string | null;
  externalId: string;
  status: string;
  /** The one branch this number belongs to: its conversations and contacts are that branch's. */
  branchId: string;
  statusReason?: string | null;
  /** Choices made per channel. readReceipts: missing means on. */
  settings?: {
    readReceipts?: boolean;
    calling?: boolean;
    callRecording?: { enabled: boolean; purpose: string; language: string };
    /** Email: what the AI agent does with emails to this inbox. Missing means off. */
    emailAgent?: "off" | "draft" | "answer";
  };
  /** Whether this kind of channel can show customers read receipts and "typing…". */
  canShowRead?: boolean;
  /** Whether customers can call this number (WhatsApp Calling), once switched on. */
  canCall?: boolean;
  /** What Relay knows about the number (not secret): account, quality, limit, onboarding, coexistence sync. */
  providerMeta?: ChannelMeta;
};

type CoexistenceSync = { status?: string; progress?: number; imported?: number; error?: string | null };

export type ChannelMeta = {
  wabaId?: string;
  businessId?: string | null;
  verifiedName?: string;
  qualityRating?: string;
  qualityFlag?: string;
  messagingLimit?: string | number;
  nameStatus?: string | null;
  username?: string | null;
  onboarding?: { method?: string; coexistence?: boolean; tokenExpiresAt?: string | null };
  registration?: { status?: string; error?: string };
  coexistence?: { windowEndsAt?: string; contacts?: CoexistenceSync; history?: CoexistenceSync };
  fake?: boolean;
};

/** A starred message in the list of them, with the chat it's in. */
export type StarredMessage = {
  id: string;
  sentAt: string;
  /** What it says, and whose it is, as in the chat list. */
  preview: Preview;
  chat: { id: string; title: string; kind: "direct" | "group"; channelType: string };
};

/** A reply that goes out later. */
export type PlannedMessage = {
  id: string;
  sendAt: string;
  /** Stays when the customer writes first. */
  onlyIfSilent: boolean;
  /** failed: it was time and it didn't go; `reason` says why. */
  status: "planned" | "failed";
  reason: string | null;
  /** A template goes out at any time; anything else only while WhatsApp's 24 hours last. */
  template: boolean;
  preview: Preview;
  by: { id: string; name: string };
};

/** A voice call in the list of calls. */
export type CallEntry = {
  id: string;
  /** Its line in the chat. */
  messageId: string | null;
  direction: "inbound" | "outbound";
  /** ringing, connecting, active, ended, missed, rejected or failed. */
  status: string;
  at: string;
  durationSec: number | null;
  /** Who talked: a teammate, or the AI agent (without an id). */
  by: { id: string | null; name: string } | null;
  /** A recording, its text or a summary was kept. */
  kept: boolean;
  /** This person may open what was kept and call back. */
  canOpen: boolean;
  chat: { id: string; title: string; channelType: string; channelName: string };
};

/** A photo, video, file or link from a chat, in the list of all of them. */
export type MediaItem = {
  kind: "photo" | "video" | "file" | "link";
  /** The attachment's id; a link has its message and address. */
  id: string;
  messageId: string;
  chatId: string;
  at: string;
  /** Sent by the business. */
  ours: boolean;
  /** The file at Relay, or where the link goes. */
  url: string;
  /** The file's name, or what was written around the link. */
  words: string | null;
  mimeType?: string | null;
  sizeBytes?: number | null;
  /** A small one exists at `${url}?preview=1`. */
  hasPreview?: boolean;
};
