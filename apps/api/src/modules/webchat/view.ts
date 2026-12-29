import { fileStorage } from "@relay/core";
import {
  readWebchatInboundId,
  type WebchatFile,
  type WebchatMessage,
  type WebchatOption,
  webchatLimits,
} from "@relay/core/webchat";
import { seal } from "@relay/core/webchat-token";
import { and, desc, eq, inArray, schema, sql } from "@relay/db";
import type { AppContext } from "../../context";

/*
 * A chat as its visitor sees it. Only kinds listed here are shown: notes, hand-overs and anything added
 * later stay with the team. Content is picked field by field, never passed on whole.
 */

const shownTypes = ["text", "image", "video", "audio", "document", "interactive", "location"];
/** Queued and failed messages haven't been sent to them. */
const sentStatuses = ["received", "sending", "accepted", "sent", "delivered", "read", "played"] as const;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);

/** Files the visitor may load, as links that work for an hour without signing in. */
export async function fileUrl(
  ctx: AppContext,
  key: string | null | undefined,
  mimeType: string | null,
  name: string,
): Promise<string | null> {
  if (!key) return null;
  const type = mimeType ?? "application/octet-stream";
  // Only what can't run in a browser opens there; the rest downloads.
  const inline = /^(image\/(jpeg|png|webp|gif)|video\/|audio\/|application\/pdf$)/.test(type);
  const url = await fileStorage()
    .signedUrl(key, { expiresIn: 3600, contentType: type, fileName: name, inline })
    .catch(() => null);
  return (
    url ?? `/api/webchat/file/${seal(ctx.config.BETTER_AUTH_SECRET, "file", { key, type, name, inline })}`
  );
}

const options = (list: unknown): WebchatOption[] =>
  (Array.isArray(list) ? (list as Record<string, unknown>[]) : []).flatMap((o) =>
    str(o.id) && str(o.title)
      ? [
          {
            id: String(o.id),
            title: String(o.title),
            ...(str(o.description) ? { description: String(o.description) } : {}),
          },
        ]
      : [],
  );

/** The choices one of our messages offered, wherever they are in it. */
export const offeredOptions = (content: Record<string, unknown>): WebchatOption[] => [
  ...options(content.options),
  ...(Array.isArray(content.cards) ? (content.cards as { buttons?: unknown }[]) : []).flatMap((c) =>
    options(c.buttons),
  ),
];

export async function visitorMessages(
  ctx: AppContext,
  conversationId: string,
  before?: string,
): Promise<{ messages: WebchatMessage[]; more: boolean }> {
  const m = schema.message;
  const rows = await ctx.db
    .select({
      id: m.id,
      direction: m.direction,
      senderType: m.senderType,
      type: m.type,
      content: m.content,
      externalId: m.externalId,
      sentAt: m.sentAt,
      agent: schema.aiAgent.name,
    })
    .from(m)
    .leftJoin(
      schema.aiAgent,
      and(eq(m.senderType, "ai_agent"), eq(schema.aiAgent.id, sql`${m.content} ->> 'aiAgentId'`)),
    )
    .where(
      and(
        eq(m.conversationId, conversationId),
        inArray(m.type, shownTypes),
        inArray(m.status, [...sentStatuses]),
        before
          ? sql`(${m.sentAt}, ${m.id}) < (select b.sent_at, b.id from message b where b.id = ${before} and b.conversation_id = ${conversationId})`
          : undefined,
      ),
    )
    .orderBy(desc(m.sentAt), desc(m.id))
    .limit(webchatLimits.page + 1);
  const page = rows.slice(0, webchatLimits.page).reverse();
  const files = await filesOf(ctx, page);

  const messages = page.map((r): WebchatMessage => {
    const c = r.content as Record<string, unknown>;
    const mine = r.direction === "inbound";
    const clientId = mine && r.externalId ? readWebchatInboundId(r.externalId)?.clientId : undefined;
    const base: WebchatMessage = {
      id: r.id,
      ...(clientId ? { clientId } : {}),
      from: mine ? "visitor" : "business",
      ...(r.senderType === "ai_agent" ? { agent: r.agent ?? "AI agent" } : {}),
      at: r.sentAt.toISOString(),
    };
    const file = files.byMessage.get(r.id);
    switch (r.type) {
      case "text":
        return { ...base, text: str(c.text) ?? "" };
      case "location": {
        const place = [str(c.name), str(c.address)].filter(Boolean).join("\n");
        const at = `${Number(c.latitude)},${Number(c.longitude)}`;
        return {
          ...base,
          ...(place ? { text: place } : {}),
          link: { title: "Open the map", url: `https://www.google.com/maps/search/?api=1&query=${at}` },
        };
      }
      case "interactive": {
        if (mine) return { ...base, text: str(c.title) ?? "" };
        const button = c.button as { text?: string; url?: string } | undefined;
        const cards = Array.isArray(c.cards) ? (c.cards as Record<string, unknown>[]) : [];
        return {
          ...base,
          ...(str(c.body) ? { text: String(c.body) } : {}),
          ...(file ? { file } : {}),
          ...(options(c.options).length ? { options: options(c.options) } : {}),
          ...(cards.length
            ? {
                cards: cards.map((card) => ({
                  photo: files.byFile.get(String(card.fileId)) ?? null,
                  text: str(card.body) ?? "",
                  options: options(card.buttons),
                })),
              }
            : {}),
          ...(button?.url && /^https?:\/\//i.test(button.url)
            ? { link: { title: button.text || "Open", url: button.url } }
            : {}),
        };
      }
      default: {
        const caption = str(c.caption) ?? str((c.media as Record<string, unknown> | undefined)?.caption);
        return { ...base, ...(caption ? { text: caption } : {}), ...(file ? { file } : {}) };
      }
    }
  });
  return { messages, more: rows.length > webchatLimits.page };
}

/** The files of these messages: attached ones by message, and card pictures by stored file. */
async function filesOf(ctx: AppContext, page: { id: string; type: string; content: unknown }[]) {
  const a = schema.attachment;
  const f = schema.storedFile;
  const ids = page.filter((r) => r.type !== "text" && r.type !== "location").map((r) => r.id);
  const cardIds = page.flatMap((r) => {
    const cards = (r.content as { cards?: { fileId?: string }[] }).cards;
    return Array.isArray(cards) ? cards.map((c) => c.fileId).filter((x): x is string => !!x) : [];
  });
  const [attached, pictures] = await Promise.all([
    ids.length
      ? ctx.db
          .select({
            messageId: a.messageId,
            kind: a.kind,
            mimeType: a.mimeType,
            fileName: a.fileName,
            sizeBytes: a.sizeBytes,
            key: sql<string | null>`coalesce(${f.storageKey}, ${a.storageKey})`,
            previewKey: f.previewKey,
            width: f.width,
            height: f.height,
          })
          .from(a)
          .leftJoin(f, eq(f.id, a.fileId))
          .where(inArray(a.messageId, ids))
      : [],
    cardIds.length
      ? ctx.db
          .select({ id: f.id, key: f.storageKey, previewKey: f.previewKey, mimeType: f.mimeType })
          .from(f)
          .where(inArray(f.id, cardIds))
      : [],
  ]);
  const preview = (key: string | null) => (key ? fileUrl(ctx, key, "image/webp", "preview.webp") : null);
  const byMessage = new Map<string, WebchatFile>();
  const byFile = new Map<string, string>();
  await Promise.all([
    ...attached.map(async (r) => {
      const kind = r.kind === "sticker" ? "image" : r.kind;
      const name = r.fileName ?? (kind === "document" ? "File" : `${kind}`);
      const [url, small] = await Promise.all([fileUrl(ctx, r.key, r.mimeType, name), preview(r.previewKey)]);
      byMessage.set(r.messageId as string, {
        kind: (["image", "video", "audio"].includes(kind) ? kind : "document") as WebchatFile["kind"],
        url,
        preview: small,
        name,
        size: r.sizeBytes,
        width: r.width,
        height: r.height,
      });
    }),
    ...pictures.map(async (p) => {
      const url = p.previewKey
        ? await preview(p.previewKey)
        : p.mimeType?.startsWith("image/")
          ? await fileUrl(ctx, p.key, p.mimeType, "photo")
          : null;
      if (url) byFile.set(p.id, url);
    }),
  ]);
  return { byMessage, byFile };
}
