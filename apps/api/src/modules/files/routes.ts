import { createHash } from "node:crypto";
import type { ChannelCapabilities } from "@relay/channels";
import { fileStorage, newId } from "@relay/core";
import { and, eq, playableKey, schema, sql, storeFile } from "@relay/db";
import { Hono } from "hono";
import sharp from "sharp";
import { z } from "zod";
import { channels } from "../../channels";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { requireSession } from "../auth/session";
import { type AccessEnv, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";
import { canWork, findConversation } from "../conversations/access";
import { FfmpegMissing, playsAnywhere, toPlayable, toVoiceNote } from "./voice";

/*
 * Files in conversations.
 *   POST /api/uploads              a teammate's file, checked against the conversation's channel limits,
 *                                  then sent with POST /api/conversations/:id/messages { uploadId }
 *   POST /api/uploads/copy         { messageId, conversationId, attachmentId? }: a message's file, to send on
 *   GET  /api/attachments/:id      any stored file the caller may see (customer media and uploads)
 *                                  ?preview=1 the small preview, ?play=1 a recording as any phone plays it,
 *                                  ?link=1 only where to get it: { url }, or null for "right here"
 */

const extensions: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "application/pdf": "pdf",
  "text/plain": "txt",
};

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024) || 1} MB`;

const UNSUPPORTED =
  "This channel can't send that kind of file. Images must be JPG or PNG; documents PDF, Word, Excel, PowerPoint or text.";

/** What a file goes out as on a channel, or undefined when it can't. An empty document list means any file. */
const kindOn = (caps: ChannelCapabilities, mimeType: string) =>
  (["image", "video", "audio", "document"] as const).find((k) =>
    caps.media[k].mimeTypes.includes(mimeType),
  ) ?? (caps.media.document.mimeTypes.length === 0 ? "document" : undefined);

const copyBody = z.object({
  messageId: z.string().min(1),
  conversationId: z.string().min(1),
  /** Which of its files, for an email with several; otherwise the only one it has. */
  attachmentId: z.string().min(1).optional(),
});

export function fileRoutes(ctx: AppContext) {
  const storage = fileStorage();
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));

  app.post("/uploads", async (c) => {
    const access = c.var.access;
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    const conversationId = form?.get("conversationId");
    // A template header picture or file is uploaded before any conversation: check it against the
    // business's channels that have templates.
    // An automation's file is uploaded in the editor, also before any conversation.
    const forTemplate = form?.get("use") === "template" || form?.get("use") === "automation";
    if (!(file instanceof File) || (!forTemplate && typeof conversationId !== "string"))
      return fail(c, 422, "invalid_input", "Send a file and the conversation it is for.");
    let accountType: string | null = null;
    if (forTemplate) {
      const accounts = await ctx.db
        .select({ type: schema.channelAccount.type })
        .from(schema.channelAccount)
        .where(eq(schema.channelAccount.organizationId, access.orgId));
      accountType = accounts.find((a) => channels().get(a.type)?.capabilities.templates)?.type ?? null;
    } else {
      const conversation = await findConversation(ctx, access, String(conversationId));
      if (!conversation) return fail(c, 404, "not_found");
      if (!(await canWork(ctx, access, conversation))) return fail(c, 403, "forbidden");
      const [account] = await ctx.db
        .select({ type: schema.channelAccount.type })
        .from(schema.channelAccount)
        .where(eq(schema.channelAccount.id, conversation.channelAccountId))
        .limit(1);
      accountType = account?.type ?? null;
    }
    const caps = accountType ? channels().get(accountType as never)?.capabilities : null;
    if (!caps) return fail(c, 409, "unsupported_channel", "Files can't be sent on this channel yet.");

    // A voice note recorded in Relay: converted to Ogg/Opus mono, WhatsApp's voice format.
    if (form?.get("use") === "voice") {
      if (!caps.media.audio.mimeTypes.includes("audio/ogg"))
        return fail(c, 409, "unsupported_channel", "This channel can't receive voice messages.");
      if (file.size === 0) return fail(c, 422, "empty_file", "The recording is empty.");
      if (file.size > 20 * 1024 * 1024) return fail(c, 413, "file_too_large", "The recording is too long.");
      let voice: Awaited<ReturnType<typeof toVoiceNote>>;
      try {
        voice = await toVoiceNote(new Uint8Array(await file.arrayBuffer()));
      } catch (err) {
        if (err instanceof FfmpegMissing)
          return fail(c, 503, "voice_unavailable", "Voice notes need ffmpeg installed on the server.");
        console.warn("voice note conversion", err);
        return fail(c, 422, "voice_unreadable", "That recording couldn't be read. Try recording again.");
      }
      if (voice.bytes.byteLength > caps.media.audio.maxBytes)
        return fail(c, 413, "file_too_large", "The voice note is too long.");
      const { file: stored } = await storeFile(ctx.db, storage, {
        organizationId: access.orgId,
        bytes: voice.bytes,
        mimeType: "audio/ogg",
        newId: () => newId("storedFile"),
        quota: "enforce",
      });
      const [row] = await ctx.db
        .insert(schema.attachment)
        .values({
          id: newId("attachment"),
          organizationId: access.orgId,
          uploadedByUserId: access.userId,
          kind: "audio",
          mimeType: "audio/ogg",
          fileName: "voice-note.ogg",
          sizeBytes: voice.bytes.byteLength,
          sha256: createHash("sha256").update(voice.bytes).digest("base64"),
          fileId: stored.id,
          storageKey: stored.storageKey,
          status: "stored",
        })
        .returning();
      if (!row) return fail(c, 500, "internal_error");
      return c.json(
        {
          upload: {
            id: row.id,
            kind: row.kind,
            mimeType: row.mimeType,
            fileName: row.fileName,
            sizeBytes: row.sizeBytes,
            url: `/api/attachments/${row.id}`,
            voice: true,
            seconds: voice.seconds,
          },
        },
        201,
      );
    }

    const mimeType = (file.type || "application/octet-stream").split(";")[0]?.trim() ?? "";
    // Stickers are only sent as stickers on purpose, never because a .webp was attached.
    // An empty document list means any file (email).
    const kind = kindOn(caps, mimeType);
    if (!kind) return fail(c, 415, "unsupported_file", UNSUPPORTED);
    if (file.size === 0) return fail(c, 422, "empty_file", "The file is empty.");
    // Photos may be over the channel's limit before shrinking, up to 25 MB; nothing else may.
    const limit = caps.media[kind].maxBytes;
    const accept = kind === "image" ? Math.max(limit, 25 * 1024 * 1024) : limit;
    if (file.size > accept)
      return fail(
        c,
        413,
        "file_too_large",
        `${kind[0]?.toUpperCase()}${kind.slice(1)}s can be up to ${mb(limit)}.`,
      );
    // Big phone photos are resized before storing (see shrinkPhoto); the limit applies afterwards.
    let bytes = new Uint8Array(await file.arrayBuffer());
    let storedMime = mimeType;
    let fileName = file.name.slice(0, 200);
    if (kind === "image") {
      const small = await shrinkPhoto(bytes, mimeType).catch(() => null);
      if (small) {
        bytes = small.bytes;
        storedMime = small.mimeType;
        if (small.mimeType !== mimeType) fileName = fileName.replace(/\.[^.]*$/, "") + ".jpg";
      }
    }
    if (bytes.byteLength > limit)
      return fail(
        c,
        413,
        "file_too_large",
        `${kind[0]?.toUpperCase()}${kind.slice(1)}s can be up to ${mb(limit)}.`,
      );
    const id = newId("attachment");
    const extension = extensions[storedMime] ?? fileName.split(".").pop()?.toLowerCase() ?? "bin";
    // Stored once per business: the same file uploaded again (or sent in a broadcast) reuses it.
    const { file: stored } = await storeFile(ctx.db, storage, {
      organizationId: access.orgId,
      bytes,
      mimeType: storedMime,
      newId: () => newId("storedFile"),
      quota: "enforce",
    });
    // A small preview for the chat (the worker makes it).
    if ((kind === "image" || kind === "video") && !stored.previewKey)
      await enqueue(
        ctx.queues.previews,
        "preview",
        { fileId: stored.id },
        { jobId: `preview_${stored.id}`, attempts: 2 },
      );
    const [row] = await ctx.db
      .insert(schema.attachment)
      .values({
        id,
        organizationId: access.orgId,
        uploadedByUserId: access.userId,
        kind,
        mimeType: storedMime,
        fileName: fileName || `${id}.${extension}`,
        sizeBytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("base64"),
        fileId: stored.id,
        storageKey: stored.storageKey,
        status: "stored",
      })
      .returning();
    if (!row) return fail(c, 500, "internal_error");
    return c.json(
      {
        upload: {
          id: row.id,
          kind: row.kind,
          mimeType: row.mimeType,
          fileName: row.fileName,
          sizeBytes: row.sizeBytes,
          url: `/api/attachments/${row.id}`,
          /** The stored file: an automation step keeps this and sends it each time it runs. */
          fileId: row.fileId,
        },
      },
      201,
    );
  });

  // Forwarding: the file of a message you can see, ready to send in another chat you can write in. The bytes
  // stay where they are; what comes back is like an upload.
  app.post("/uploads/copy", async (c) => {
    const access = c.var.access;
    const parsed = await parseBody(c, copyBody);
    if ("error" in parsed) return parsed.error;
    const [message] = await ctx.db
      .select()
      .from(schema.message)
      .where(
        and(eq(schema.message.id, parsed.data.messageId), eq(schema.message.organizationId, access.orgId)),
      )
      .limit(1);
    // A note is the team's own: it never goes to a customer.
    if (!message || message.type === "note" || !(await findConversation(ctx, access, message.conversationId)))
      return fail(c, 404, "not_found");
    const to = await findConversation(ctx, access, parsed.data.conversationId);
    if (!to) return fail(c, 404, "not_found");
    if (!(await canWork(ctx, access, to))) return fail(c, 403, "forbidden", "You can't write in that chat.");
    const [file] = await ctx.db
      .select()
      .from(schema.attachment)
      .where(
        and(
          eq(schema.attachment.messageId, message.id),
          eq(schema.attachment.status, "stored"),
          parsed.data.attachmentId ? eq(schema.attachment.id, parsed.data.attachmentId) : undefined,
        ),
      )
      .limit(1);
    if (!file?.storageKey || !file.mimeType)
      return fail(c, 409, "not_ready", "The file of this message isn't here, so it can't be sent on.");
    const [account] = await ctx.db
      .select({ type: schema.channelAccount.type })
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, to.channelAccountId))
      .limit(1);
    const caps = account ? channels().get(account.type)?.capabilities : null;
    if (!caps) return fail(c, 409, "unsupported_channel", "Files can't be sent on this channel yet.");
    const mimeType = file.mimeType.split(";")[0]?.trim() ?? "";
    const sticker = file.kind === "sticker" && caps.media.sticker.mimeTypes.includes(mimeType);
    const kind = sticker ? "sticker" : kindOn(caps, mimeType);
    if (!kind) return fail(c, 415, "unsupported_file", UNSUPPORTED);
    if ((file.sizeBytes ?? 0) > caps.media[kind].maxBytes)
      return fail(
        c,
        413,
        "file_too_large",
        `This file is too large for that channel: up to ${mb(caps.media[kind].maxBytes)}.`,
      );
    const [row] = await ctx.db
      .insert(schema.attachment)
      .values({
        id: newId("attachment"),
        organizationId: access.orgId,
        uploadedByUserId: access.userId,
        kind,
        mimeType: file.mimeType,
        fileName: file.fileName,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        fileId: file.fileId,
        storageKey: file.storageKey,
        status: "stored",
      })
      .returning();
    if (!row) return fail(c, 500, "internal_error");
    const content = message.content as { voice?: boolean; transcriptSeconds?: number };
    return c.json(
      {
        upload: {
          id: row.id,
          kind: row.kind,
          mimeType: row.mimeType,
          fileName: row.fileName ?? `${kind}.${extensions[mimeType] ?? "bin"}`,
          sizeBytes: row.sizeBytes,
          url: `/api/attachments/${row.id}`,
          ...(kind === "audio" && content.voice !== false
            ? { voice: true, seconds: content.transcriptSeconds ?? null }
            : {}),
        },
      },
      201,
    );
  });

  app.get("/attachments/:id", async (c) => {
    const access = c.var.access;
    const [file] = await ctx.db
      .select()
      .from(schema.attachment)
      .where(
        and(eq(schema.attachment.id, c.req.param("id")), eq(schema.attachment.organizationId, access.orgId)),
      )
      .limit(1);
    if (!file) return fail(c, 404, "not_found");
    if (file.messageId) {
      const [message] = await ctx.db
        .select({ conversationId: schema.message.conversationId })
        .from(schema.message)
        .where(eq(schema.message.id, file.messageId))
        .limit(1);
      if (!message || !(await findConversation(ctx, access, message.conversationId)))
        return fail(c, 404, "not_found");
    } else if (file.uploadedByUserId !== access.userId) {
      // An unsent upload is only its uploader's, unless it is a template's header file.
      const [usedBy] = await ctx.db
        .select({ id: schema.messageTemplate.id })
        .from(schema.messageTemplate)
        .where(
          and(
            eq(schema.messageTemplate.organizationId, access.orgId),
            sql`${schema.messageTemplate.content}->'header'->>'attachmentId' = ${file.id}`,
          ),
        )
        .limit(1);
      if (!usedBy) return fail(c, 404, "not_found");
    }
    if (file.status === "pending") return fail(c, 409, "not_ready", "The file is still being downloaded.");
    if (file.status === "failed" || !file.storageKey)
      return fail(c, 410, "unavailable", file.error ?? "The file could not be downloaded from the channel.");
    // ?preview=1: the small chat preview when there is one (else the file itself).
    let key = file.storageKey;
    let contentType = file.mimeType;
    if (c.req.query("preview") && file.fileId) {
      const [stored] = await ctx.db
        .select({ previewKey: schema.storedFile.previewKey })
        .from(schema.storedFile)
        .where(eq(schema.storedFile.id, file.fileId))
        .limit(1);
      if (stored?.previewKey) {
        key = stored.previewKey;
        contentType = "image/webp";
      }
    }
    let name = (file.fileName ?? file.id).replace(/["\r\n]/g, "");
    if (c.req.query("play") && file.mimeType?.startsWith("audio/") && !playsAnywhere(file.mimeType)) {
      // Made the first time somebody listens, and kept next to the original.
      const playKey = playableKey(file.storageKey);
      try {
        if (!(await storage.exists(playKey))) {
          await storage.put(playKey, await toPlayable(await storage.get(file.storageKey)), {
            contentType: "audio/mp4",
          });
        }
      } catch (err) {
        if (err instanceof FfmpegMissing)
          return fail(c, 503, "voice_unavailable", "Voice messages need ffmpeg installed on the server.");
        console.warn("playable copy", err);
        return fail(c, 422, "voice_unreadable", "This recording can't be played.");
      }
      key = playKey;
      contentType = "audio/mp4";
      name = `${name.replace(/\.[^.]*$/, "")}.m4a`;
    }
    // SVG can carry script, so never show a customer-supplied one inline on our origin — download it.
    const isSvg = (file.mimeType ?? "").toLowerCase().includes("svg");
    const inline =
      !isSvg && (/^(image|video|audio)\//.test(file.mimeType ?? "") || file.mimeType === "application/pdf");
    // On S3 the browser fetches the bytes straight from the bucket with a 5-minute link.
    const url = await storage.signedUrl(key, {
      expiresIn: 300,
      fileName: name,
      contentType,
      inline: inline || key !== file.storageKey,
    });
    // Apps follow a link themselves: a redirect would take the session along to the storage provider.
    if (c.req.query("link")) return c.json({ url });
    if (url) return c.redirect(url, 302);
    const bytes = await storage.get(key);
    return c.body(new Uint8Array(bytes).buffer as ArrayBuffer, 200, {
      "content-type": contentType ?? "application/octet-stream",
      "content-length": String(bytes.byteLength),
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`,
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
    });
  });

  return app;
}

/** Longest side a stored photo keeps; WhatsApp delivers photos smaller than this anyway. */
const MAX_SIDE = 2048;

/**
 * Shrinks a big photo a teammate uploads (phones send 3–8 MB at 4000+ px): at most 2048 px on the
 * longest side, JPEG quality 85, rotation applied. No visible difference in a chat, 5–10× smaller.
 * PNGs with transparency stay PNG. Returns null when the photo is already small enough.
 */
export async function shrinkPhoto(bytes: Uint8Array, mimeType: string) {
  if (mimeType !== "image/jpeg" && mimeType !== "image/png") return null;
  const image = sharp(bytes, { failOn: "error" });
  const meta = await image.metadata();
  const w = meta.autoOrient?.width ?? meta.width ?? 0;
  const h = meta.autoOrient?.height ?? meta.height ?? 0;
  if (Math.max(w, h) <= MAX_SIDE && bytes.byteLength <= 1.5 * 1024 * 1024) return null;
  const resized = image
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true });
  const keepPng = mimeType === "image/png" && meta.hasAlpha;
  const out = keepPng
    ? await resized.png({ compressionLevel: 9, palette: true }).toBuffer()
    : await resized.flatten({ background: "#ffffff" }).jpeg({ quality: 85, mozjpeg: true }).toBuffer();
  // Never store a "smaller" version that came out bigger.
  if (out.byteLength >= bytes.byteLength) return null;
  return { bytes: new Uint8Array(out), mimeType: keepPng ? "image/png" : "image/jpeg" };
}
