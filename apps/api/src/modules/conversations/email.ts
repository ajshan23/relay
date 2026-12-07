import { type EmailProviderMeta, htmlToText, normalizeEmail, textToHtml } from "@relay/channels";
import { and, desc, eq, inArray, isNull, schema } from "@relay/db";
import { z } from "zod";
import type { AppContext } from "../../context";

/*
 * Writing an email in a conversation: the subject defaults to "Re: <their subject>", the reply is
 * threaded under their latest email (In-Reply-To / References) so it lands in the same thread in their
 * mail app, and the channel's signature goes under it.
 */

export const emailBody = z
  .object({
    subject: z.string().trim().max(500).optional(),
    /** The body as HTML (from the rich editor). */
    html: z.string().max(400_000).optional(),
    /** The body as plain text (when written without formatting). */
    text: z.string().max(200_000).optional(),
    cc: z.array(z.string().trim().max(254)).max(20).optional(),
    bcc: z.array(z.string().trim().max(254)).max(20).optional(),
    /** Files uploaded first through POST /api/uploads. */
    uploadIds: z.array(z.string()).max(10).optional(),
  })
  .refine((b) => (b.html && htmlToText(b.html)) || b.text?.trim() || b.uploadIds?.length, {
    message: "Write something or attach a file",
  });

type Addr = { address: string; name: string | null };

/** The latest email the customer sent in this conversation: what a reply threads under. */
async function lastInboundEmail(ctx: AppContext, conversationId: string) {
  const [row] = await ctx.db
    .select({ content: schema.message.content })
    .from(schema.message)
    .where(
      and(
        eq(schema.message.conversationId, conversationId),
        eq(schema.message.direction, "inbound"),
        eq(schema.message.type, "email"),
      ),
    )
    .orderBy(desc(schema.message.sentAt))
    .limit(1);
  return (row?.content ?? null) as {
    subject?: string;
    messageId?: string | null;
    references?: string[];
    cc?: Addr[];
  } | null;
}

/** "Re: Invoice" once, never "Re: Re: Invoice". */
export function replySubject(subject: string): string {
  const s = subject.trim();
  if (!s) return "";
  return /^(re|aw|sv|antw)\s*:/i.test(s) ? s : `Re: ${s}`;
}

export type EmailCompose =
  | { ok: true; content: Record<string, unknown>; uploads: string[] }
  | { ok: false; code: string; message: string };

export async function composeEmail(
  ctx: AppContext,
  conversation: { id: string; organizationId: string; contactIdentityId: string | null },
  account: typeof schema.channelAccount.$inferSelect,
  body: z.infer<typeof emailBody>,
): Promise<EmailCompose> {
  const meta = account.providerMeta as Partial<EmailProviderMeta>;
  const last = await lastInboundEmail(ctx, conversation.id);
  const subject = body.subject?.trim() || replySubject(last?.subject ?? "") || "(no subject)";

  const cc: Addr[] = [];
  for (const raw of body.cc ?? []) {
    const address = normalizeEmail(raw);
    if (!address) return { ok: false, code: "invalid_cc", message: `"${raw}" isn't an email address.` };
    cc.push({ address, name: null });
  }
  const bcc: Addr[] = [];
  for (const raw of body.bcc ?? []) {
    const address = normalizeEmail(raw);
    if (!address) return { ok: false, code: "invalid_bcc", message: `"${raw}" isn't an email address.` };
    bcc.push({ address, name: null });
  }

  // The body: from the editor's HTML, or plain text made into simple HTML. The signature goes under.
  const signature = meta.signature?.trim() || null;
  let html = body.html?.trim() || textToHtml(body.text?.trim() ?? "");
  let text = body.html?.trim() ? htmlToText(body.html) : (body.text?.trim() ?? "");
  if (signature) {
    html += `<br><div style="color:#555;font-family:Arial,Helvetica,sans-serif;font-size:13px">${textToHtml(signature)}</div>`;
    text += `\n\n${signature}`;
  }

  const uploads = body.uploadIds ?? [];
  if (uploads.length) {
    const found = await ctx.db
      .select({ id: schema.attachment.id, sizeBytes: schema.attachment.sizeBytes })
      .from(schema.attachment)
      .where(
        and(
          inArray(schema.attachment.id, uploads),
          eq(schema.attachment.organizationId, conversation.organizationId),
          isNull(schema.attachment.messageId),
        ),
      );
    if (found.length !== new Set(uploads).size)
      return { ok: false, code: "invalid_upload", message: "A file was not found or was already sent." };
    const total = found.reduce((n, f) => n + (f.sizeBytes ?? 0), 0);
    if (total > 25 * 1024 * 1024)
      return { ok: false, code: "too_big", message: "Files on one email can be up to 25 MB together." };
  }

  // Who it goes to, kept on the message so the thread can show it.
  const to: Addr[] = [];
  if (conversation.contactIdentityId) {
    const [identity] = await ctx.db
      .select({ address: schema.contactIdentity.externalId, name: schema.contactIdentity.profileName })
      .from(schema.contactIdentity)
      .where(eq(schema.contactIdentity.id, conversation.contactIdentityId))
      .limit(1);
    if (identity) to.push({ address: identity.address, name: identity.name });
  }

  const references = last?.messageId ? [...(last.references ?? []), last.messageId].slice(-20) : [];
  return {
    ok: true,
    uploads,
    content: {
      type: "email",
      subject,
      text,
      html,
      to,
      cc,
      bcc,
      inReplyTo: last?.messageId ?? null,
      references,
    },
  };
}
