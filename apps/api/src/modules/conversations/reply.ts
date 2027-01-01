import { pinSchema } from "@relay/core/places";
import { type TemplateContent, templateMessageContent, templateVariables } from "@relay/core/templates";
import { and, eq, isNull, schema } from "@relay/db";
import { z } from "zod";
import { channels } from "../../channels";
import type { AppContext } from "../../context";
import type { Conversation } from "./access";

/*
 * A teammate's reply in a chat: text, a file uploaded first, or a template. Checked here against the channel and
 * made into what the message will hold, for sending now (routes.ts) and for later (planned.ts).
 */

export const sendBody = z
  .object({
    text: z.string().trim().max(4096, "Messages can be up to 4096 characters").optional(),
    uploadId: z.string().optional(),
    /** The uploaded audio is a voice note recorded in Relay (sent as a WhatsApp voice message). */
    voice: z.boolean().optional(),
    /** Send a ready template, with a value for each of its details. Allowed outside the window. */
    templateId: z.string().optional(),
    values: z.record(z.string(), z.string().max(1000)).optional(),
    /** A pin on the map. */
    location: pinSchema.optional(),
    replyToMessageId: z.string().optional(),
    /** Sent on from another chat: the team sees it marked. WhatsApp shows the customer no such mark. */
    forwarded: z.boolean().optional(),
  })
  .refine((b) => b.uploadId || b.text || b.templateId || b.location, {
    message: "Write a message or attach a file",
  });

type Refused = { ok: false; status: 409 | 422; code: string; message: string };
export type ComposedReply = {
  ok: true;
  type: string;
  content: Record<string, unknown>;
  attachmentIds: string[];
  replyToMessageId: string | null;
};

const refuse = (status: Refused["status"], code: string, message: string): Refused => ({
  ok: false,
  status,
  code,
  message,
});

/** `at`: when it goes out. A chat that is open now may be closed by then. */
export async function composeReply(
  ctx: AppContext,
  conversation: Conversation,
  body: z.infer<typeof sendBody>,
  at = new Date(),
): Promise<ComposedReply | Refused> {
  const templateId = body.templateId;
  if (!templateId && (!conversation.windowExpiresAt || conversation.windowExpiresAt <= at)) {
    return refuse(
      409,
      "window_closed",
      "The reply window has closed. Only an approved template can be sent now.",
    );
  }
  const [account] = await ctx.db
    .select()
    .from(schema.channelAccount)
    .where(eq(schema.channelAccount.id, conversation.channelAccountId))
    .limit(1);
  const caps = account ? channels().get(account.type)?.capabilities : null;
  if (!account || !caps)
    return refuse(409, "unsupported_channel", "Replies on this channel aren't built yet.");
  const allowed =
    conversation.kind === "group"
      ? (caps.groups?.outboundTypes ?? [])
      : [
          ...["text", "image", "video", "audio", "document", "sticker", "template"],
          ...(account.type === "whatsapp" ? ["location"] : []),
        ];

  const { text, uploadId } = body;
  if (text && text.length > caps.maxTextLength)
    return refuse(422, "too_long", `Messages on this channel can be up to ${caps.maxTextLength} characters.`);

  let upload: typeof schema.attachment.$inferSelect | null = null;
  if (uploadId) {
    const [row] = await ctx.db
      .select()
      .from(schema.attachment)
      .where(
        and(
          eq(schema.attachment.id, uploadId),
          eq(schema.attachment.organizationId, conversation.organizationId),
          isNull(schema.attachment.messageId),
        ),
      )
      .limit(1);
    if (!row) return refuse(422, "invalid_upload", "That file was not found or was already sent.");
    upload = row;
  }
  // A template: it must be ready on this conversation's channel, with every detail filled in.
  let templateContent: Record<string, unknown> | null = null;
  if (templateId) {
    const [row] = await ctx.db
      .select({ template: schema.messageTemplate, copy: schema.templateChannel })
      .from(schema.messageTemplate)
      .innerJoin(
        schema.templateChannel,
        and(
          eq(schema.templateChannel.templateId, schema.messageTemplate.id),
          eq(schema.templateChannel.channelAccountId, conversation.channelAccountId),
        ),
      )
      .where(
        and(
          eq(schema.messageTemplate.id, templateId),
          eq(schema.messageTemplate.organizationId, conversation.organizationId),
        ),
      )
      .limit(1);
    if (!row) return refuse(422, "template_not_on_channel", "That template isn't published on this channel.");
    if (row.copy.status !== "ready")
      return refuse(409, "template_not_ready", "That template isn't approved on this channel yet.");
    const tc = row.template.content as unknown as TemplateContent;
    const values: Record<string, string> = {};
    const missing: string[] = [];
    for (const name of templateVariables(tc)) {
      const v = body.values?.[name]?.trim();
      if (v) values[name] = v;
      else missing.push(name.replace(/_/g, " "));
    }
    if (missing.length) return refuse(422, "missing_values", `Fill in: ${missing.join(", ")}.`);
    templateContent = templateMessageContent(row.template, values);
  }

  const pin = templateContent || upload ? undefined : body.location;
  const type = templateContent ? "template" : upload ? upload.kind : pin ? "location" : "text";
  if (!allowed.includes(type))
    return refuse(422, "unsupported_type", `This conversation can't receive ${type} messages.`);

  let replyToMessageId: string | null = null;
  if (body.replyToMessageId) {
    const [target] = await ctx.db
      .select({ id: schema.message.id })
      .from(schema.message)
      .where(
        and(eq(schema.message.id, body.replyToMessageId), eq(schema.message.conversationId, conversation.id)),
      )
      .limit(1);
    if (!target) return refuse(422, "invalid_input", "replyToMessageId is not in this conversation");
    replyToMessageId = target.id;
  }

  const content: Record<string, unknown> = templateContent
    ? templateContent
    : upload
      ? {
          type,
          caption: text ?? null,
          ...(type === "audio" && body.voice ? { voice: true } : {}),
          media: {
            providerMediaId: null,
            mimeType: upload.mimeType,
            fileName: upload.fileName,
            sha256: upload.sha256,
            caption: text ?? null,
          },
        }
      : pin
        ? { type, ...pin }
        : { type: "text", text };
  return { ok: true, type, content, attachmentIds: upload ? [upload.id] : [], replyToMessageId };
}
