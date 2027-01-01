import type { MediaItem } from "@relay/core/inbox-types";
import { and, desc, eq, inArray, notInArray, type SQL, schema, sql } from "@relay/db";
import { Hono } from "hono";
import type { AppContext } from "../../context";
import { requireSession } from "../auth/session";
import { type AccessEnv, fail, requireOrg } from "../branches/access";
import { visibleTo } from "../conversations/access";

/*
 * Everything a customer and the team sent each other, without looking through the chat for it.
 *   GET /api/media?chat= or ?contact=&show=photos|files|links&before=   newest first, a page at a time
 * Only from chats the person sees; a contact's come from all of them.
 */

const PAGE = 60;
const m = schema.message;
const c = schema.conversation;
const a = schema.attachment;
const LINK = /\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)"'\]]/g;

export function mediaRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));

  app.get("/", async (c0) => {
    const { chat, contact, before, show = "photos" } = c0.req.query();
    if (!chat && !contact) return fail(c0, 422, "invalid_input", "Say which chat or contact.");
    const where = (...more: (SQL | undefined)[]) =>
      and(
        eq(m.organizationId, c0.var.access.orgId),
        visibleTo(c0.var.access),
        chat ? eq(c.id, chat) : eq(c.contactId, contact ?? ""),
        notInArray(m.type, ["note", "reaction", "call", "sticker"]),
        sql`not (${m.direction} = 'outbound' and ${m.status} = 'failed')`,
        before
          ? sql`(${m.sentAt}, ${m.id}) < (select x.sent_at, x.id from ${m} x where x.id = ${before})`
          : undefined,
        ...more,
      );
    const from = {
      messageId: m.id,
      chatId: m.conversationId,
      at: m.sentAt,
      direction: m.direction,
      type: m.type,
      content: m.content,
    };
    const answer = (items: MediaItem[], more: string | null) => c0.json({ items, nextBefore: more });

    if (show === "links") {
      const rows = await ctx.db
        .select(from)
        .from(m)
        .innerJoin(c, eq(c.id, m.conversationId))
        .where(where(sql`coalesce(${m.content} ->> 'text', ${m.content} ->> 'caption') ~* 'https?://'`))
        .orderBy(desc(m.sentAt), desc(m.id))
        .limit(PAGE + 1);
      const items = rows.slice(0, PAGE).flatMap((r) => {
        const content = r.content as Record<string, unknown>;
        const text = String(content.text ?? content.caption ?? "");
        return [...new Set(text.match(LINK) ?? [])].map(
          (url): MediaItem => ({
            kind: "link",
            id: `${r.messageId}:${url}`,
            messageId: r.messageId,
            chatId: r.chatId,
            at: r.at.toISOString(),
            ours: r.direction === "outbound",
            url,
            // The words around it say what it was for.
            words: text.replace(url, "").replace(/\s+/g, " ").trim().slice(0, 140) || null,
          }),
        );
      });
      return answer(items, rows.length > PAGE ? (rows[PAGE - 1]?.messageId ?? null) : null);
    }

    const picture = sql`(${a.mimeType} like 'image/%' or ${a.mimeType} like 'video/%')`;
    // A message carries one file, an email any number: the page is counted in messages.
    const hasOne = show === "files" ? sql`not ${picture}` : picture;
    const fits = and(
      eq(a.status, "stored"),
      hasOne,
      // Voice messages are listened to in the chat; pictures inside an email's text aren't sent by anybody.
      show === "files" ? sql`${a.kind} <> 'audio'` : undefined,
      sql`not (${m.type} = 'email' and ${a.fileName} is null)`,
    );
    const messages = await ctx.db
      .select(from)
      .from(m)
      .innerJoin(c, eq(c.id, m.conversationId))
      .where(where(sql`exists (select 1 from ${a} where ${a.messageId} = ${m.id} and ${fits})`))
      .orderBy(desc(m.sentAt), desc(m.id))
      .limit(PAGE + 1);
    const page = messages.slice(0, PAGE);
    const files = page.length
      ? await ctx.db
          .select({
            id: a.id,
            messageId: a.messageId,
            mimeType: a.mimeType,
            fileName: a.fileName,
            sizeBytes: a.sizeBytes,
            hasPreview: sql<boolean>`${schema.storedFile.previewKey} is not null`,
          })
          .from(a)
          .innerJoin(m, eq(m.id, a.messageId))
          .leftJoin(schema.storedFile, eq(schema.storedFile.id, a.fileId))
          .where(
            and(
              inArray(
                a.messageId,
                page.map((x) => x.messageId),
              ),
              fits,
            ),
          )
          .orderBy(a.createdAt, a.id)
      : [];
    const items = page.flatMap((r) =>
      files
        .filter((f) => f.messageId === r.messageId)
        .map(
          (f): MediaItem => ({
            kind: f.mimeType?.startsWith("video/")
              ? "video"
              : f.mimeType?.startsWith("image/")
                ? "photo"
                : "file",
            id: f.id,
            messageId: r.messageId,
            chatId: r.chatId,
            at: r.at.toISOString(),
            ours: r.direction === "outbound",
            url: `/api/attachments/${f.id}`,
            words: f.fileName ?? null,
            mimeType: f.mimeType,
            sizeBytes: f.sizeBytes,
            hasPreview: f.hasPreview,
          }),
        ),
    );
    return answer(items, messages.length > PAGE ? (page.at(-1)?.messageId ?? null) : null);
  });

  return app;
}
