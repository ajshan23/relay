/*
 * @relay/channels: every messaging channel, translated into one Relay shape.
 * The worker and API use createChannelRegistry(); storage and queues live in the API and worker.
 */
export {
  type AccountRef,
  type ChannelAdapter,
  type ChannelRegistry,
  type ConnectResult,
  createChannelRegistry,
  type GroupAdapter,
  type TemplateAdapter,
} from "./adapter";
export * from "./email/address";
export {
  type BroadcastEmailInput,
  broadcastEmailContent,
  fillEmail,
  unsubscribeFooter,
} from "./email/broadcast";
export { emailCapabilities } from "./email/capabilities";
export { type EmailProviderMeta, emailSender } from "./email/meta";
export {
  emailMediaId,
  MAX_HTML_CHARS,
  type ParsedEmail,
  parseRawEmail,
  parseSesWebhook,
  type SesReceivedPayload,
} from "./email/parse";
export { htmlToText, replyPart, textToHtml } from "./email/reply";
export {
  agentMayAnswer,
  automaticReplyHeaders,
  type EmailToAnswer,
  replyEmail,
  replySubject,
} from "./email/reply-email";
export {
  awsClientConfig,
  composeRawEmail,
  createSesClient,
  type DomainCheck,
  LOCAL_MAIL_BUCKET,
  type SesClient,
  type SesConfig,
} from "./email/ses";
export * from "./email/sns";
export * from "./meta/errors";
export { createGraphClient, type GraphClient, type GraphConfig } from "./meta/graph";
export { signMetaPayload, verifyMetaHandshake, verifyMetaSignature } from "./meta/signature";
export * from "./status";
export * from "./types";
export type { WebchatConfig } from "./webchat/adapter";
export { webchatCapabilities } from "./webchat/capabilities";
export * from "./whatsapp/calls";
export { whatsappCapabilities, whatsappPerSecond } from "./whatsapp/capabilities";
export { fetchWhatsAppMedia } from "./whatsapp/media";
export * from "./whatsapp/onboarding";
export { parseWhatsAppWebhook } from "./whatsapp/parse";
export {
  buildWhatsAppSendBody,
  describeWhatsAppNumber,
  markWhatsAppRead,
  sendWhatsAppMessage,
  subscribeWhatsAppAccount,
  type WhatsAppAccount,
} from "./whatsapp/send";
export {
  buildWhatsAppTemplate,
  buildWhatsAppTemplateMessage,
  parseWhatsAppTemplate,
} from "./whatsapp/templates";
