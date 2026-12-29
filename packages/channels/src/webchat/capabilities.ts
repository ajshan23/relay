import type { ChannelCapabilities } from "../types";

const MB = 1024 * 1024;

/**
 * Website chat: Relay's own channel, so the limits are ours. No reply window and no templates. Buttons and
 * lists have WhatsApp's sizes, so whatever Mira or the team sends looks the same on both.
 */
export const webchatCapabilities: ChannelCapabilities = {
  replyWindowHours: null,
  templatesOutsideWindow: false,
  maxReplyButtons: 3,
  maxListRows: 10,
  maxTextLength: 4096,
  media: {
    image: { maxBytes: 10 * MB, mimeTypes: ["image/jpeg", "image/png", "image/webp", "image/gif"] },
    video: { maxBytes: 16 * MB, mimeTypes: ["video/mp4"] },
    audio: { maxBytes: 16 * MB, mimeTypes: ["audio/mpeg", "audio/mp4"] },
    document: {
      maxBytes: 25 * MB,
      mimeTypes: [
        "application/pdf",
        "text/plain",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.ms-powerpoint",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ],
    },
    sticker: { maxBytes: 0, mimeTypes: [] },
  },
  readReceipts: true,
  typingIndicator: true,
  reactions: false,
  groups: null,
  templates: null,
  // Nobody can be written to first here: a visitor is only there once they've opened the chat.
  broadcast: null,
};
