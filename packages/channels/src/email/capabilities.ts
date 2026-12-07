import type { ChannelCapabilities } from "../types";

const MB = 1024 * 1024;

/**
 * Email through Amazon SES. No reply window and no templates: any email can be sent at any time.
 * SES takes messages up to 40 MB including files (base64 makes files a third bigger), so files are
 * kept under 25 MB in all.
 */
export const emailCapabilities: ChannelCapabilities = {
  replyWindowHours: null,
  templatesOutsideWindow: false,
  maxReplyButtons: 0,
  maxListRows: 0,
  maxTextLength: 200_000,
  media: {
    image: { maxBytes: 25 * MB, mimeTypes: ["image/jpeg", "image/png", "image/gif", "image/webp"] },
    video: { maxBytes: 25 * MB, mimeTypes: ["video/mp4", "video/quicktime", "video/webm"] },
    audio: {
      maxBytes: 25 * MB,
      mimeTypes: ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/aac"],
    },
    document: { maxBytes: 25 * MB, mimeTypes: [] },
    sticker: { maxBytes: 0, mimeTypes: [] },
  },
  readReceipts: false,
  typingIndicator: false,
  reactions: false,
  groups: null,
  templates: null,
  // SES's default production rate is 14 a second; the engine reads the real rate from SES.
  broadcast: { content: "email", addressKind: "email", dailyLimit: "none", perSecond: 14 },
};
