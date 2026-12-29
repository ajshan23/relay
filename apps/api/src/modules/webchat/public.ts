import { createHash } from "node:crypto";
import { fileStorage, newId, publishInboxEvent } from "@relay/core";
import { readPhone } from "@relay/core/phone";
import {
  siteAllowed,
  siteOf,
  type WebchatOpen,
  type WebchatPayload,
  webchatLimits,
  webchatSettings,
} from "@relay/core/webchat";
import { newWebchatVisitor, readWebchatToken, seal, unseal } from "@relay/core/webchat-token";
import { agentOnDuty, and, eq, inArray, lte, schema, sql, storeFile } from "@relay/db";
import { reportError } from "@relay/errors";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { type Limit, useUp, visitorOf } from "../../lib/limit";
import { fail } from "../branches/access";
import { shrinkPhoto } from "../files/routes";
import { webhookJobOptions } from "../webhooks/meta";
import { createWebchatLookup, visitorChat, type WebchatAccount } from "./shared";
import { fileUrl, offeredOptions, visitorMessages } from "./view";

/*
 * What a visitor's browser calls from the chat on a business's website. No account: the chat's key says
 * which business, and a signed token (made on the first visit, kept by their browser) which visitor.
 *   GET  /api/webchat/config/:key   for the button, from any website: whether and how to show it
 *   POST /api/webchat/open          the chat window opens: its looks, and the visitor's own chat
 *   GET  /api/webchat/messages      the newest messages, or the ones ?before= a message
 *   POST /api/webchat/messages      they write, tap a choice or send a file
 *   POST /api/webchat/files         a file to send with the next message
 *   POST /api/webchat/seen          they saw everything up to a message
 * Live updates are in stream.ts, on the live updates process.
 *
 * A message is stored like a webhook and answered at once; the worker does the rest, the same way as for
 * WhatsApp. Strangers can call all of this, so uses are counted by visitor, address and chat.
 */

const text = z.string().trim();
const messageBody = z.object({
  /** Made by the browser: sending the same message again changes nothing. */
  id: z.string().regex(/^[\w-]{8,40}$/),
  text: text.max(webchatLimits.messageChars).optional(),
  /** A tap on one of our choices. */
  tap: z.object({ messageId: z.string().max(40), optionId: z.string().max(300) }).optional(),
  /** What POST /files gave back. */
  file: z.string().max(4_000).optional(),
  /** Asked before the first message, when the business wants it. */
  about: z
    .object({ name: text.max(80), email: text.max(200), phone: text.max(40) })
    .partial()
    .optional(),
  page: z.object({ url: z.string().max(2_000), title: z.string().max(300).nullish() }).optional(),
});

type Upload = { visitor: string; id: string; mimeType: string; sha256: string; name: string };

export function webchatRoutes(ctx: AppContext) {
  const app = new Hono();
  const find = createWebchatLookup(ctx);
  const secret = ctx.config.BETTER_AUTH_SECRET;

  // Answers are for this visitor alone (the button's look isn't; it sets its own).
  app.use(async (c, next) => {
    await next();
    if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
  });
  app.use(bodyLimit({ maxSize: webchatLimits.fileBytes + 64 * 1024 }));

  const gone = (c: Context) => fail(c, 404, "chat_off", "This chat isn't available right now.");
  const busy = (c: Context) =>
    fail(c, 503, "try_later", "This can't be sent right now. Try again in a moment.");
  /** The answer when a limit is full, else null. Strangers aren't served while uses can't be counted. */
  async function over(c: Context, limits: Limit[]) {
    const room = await useUp(ctx, limits);
    if (room === "ok") return null;
    if (room === "unknown") return busy(c);
    c.header("retry-after", "60");
    return fail(c, 429, "slow_down", "That's a lot at once. Wait a minute and try again.");
  }

  // ---------------------------------------------------------------- the button

  app.get("/config/:key", async (c) => {
    const key = c.req.param("key");
    const account = await find.account(key);
    // The browser says which website is asking, and a page can't change that.
    const origin = c.req.header("origin");
    const settings = account ? webchatSettings(account.providerMeta) : null;
    const on = !!settings && (!origin || siteAllowed(settings.sites, origin));
    if (account && on && origin) noteSeen(account, origin);
    c.header("access-control-allow-origin", "*");
    c.res.headers.delete("access-control-allow-credentials");
    c.header("vary", "origin");
    c.header("cache-control", "public, max-age=30");
    return c.json(
      on && account && settings
        ? {
            on: true,
            app: ctx.config.WEB_URL,
            name: account.displayName,
            colour: settings.colour,
            side: settings.side,
          }
        : { on: false, reason: account ? "website_not_allowed" : "not_found" },
    );
  });

  /** Notes that the button is really on their website, at most once an hour. */
  function noteSeen(account: WebchatAccount, origin: string) {
    const site = siteOf(origin);
    if (!site) return;
    void (async () => {
      const first = await ctx.redis.set(`relay:web:seen:${account.id}:${site}`, "1", "EX", 3600, "NX");
      if (!first) return;
      const seen = JSON.stringify({ seenOn: site, seenAt: new Date().toISOString() });
      const ca = schema.channelAccount;
      await ctx.db
        .update(ca)
        .set({ providerMeta: sql`${ca.providerMeta} || ${seen}::jsonb` } as never)
        .where(eq(ca.id, account.id));
    })().catch((err) => console.warn("website chat: not noted as seen", (err as Error).message));
  }

  // ---------------------------------------------------------------- the window

  app.post("/open", async (c) => {
    const body = z
      .object({
        key: z.string().max(60),
        token: z.string().max(100).nullish(),
        /** The website the window is on. Null when it's open on its own, from a link. */
        site: z.string().max(300).nullable(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return gone(c);
    const { key, token, site } = body.data;
    const full = await over(c, [{ key: `web-open:${visitorOf(c)}`, max: 120, seconds: 60 }]);
    if (full) return full;
    const account = await find.account(key);
    if (!account) return gone(c);
    const settings = webchatSettings(account.providerMeta);
    if (site !== null && !siteAllowed(settings.sites, site)) return gone(c);

    const known = token ? readWebchatToken(secret, key, token) : null;
    const visitor = known && token ? { visitorId: known, token } : newWebchatVisitor(secret, key);
    const chat = known ? await visitorChat(ctx, account, known) : null;
    const [thread, agent, logo] = await Promise.all([
      chat ? visitorMessages(ctx, chat.id) : { messages: [], more: false },
      answering(account),
      logoOf(account),
    ]);
    return c.json({
      token: visitor.token,
      name: account.displayName,
      logo,
      agent,
      colour: settings.colour,
      greeting: settings.greeting,
      note: settings.note,
      questions: settings.questions,
      ask: chat ? null : settings.ask,
      ...thread,
      seenId: chat?.providerReadMessageId ?? null,
    } satisfies WebchatOpen);
  });

  /** The AI agent that would answer a new chat here now. */
  async function answering(account: WebchatAccount) {
    const A = schema.aiAgent;
    const [agent] = await ctx.db
      .select()
      .from(A)
      .where(and(eq(A.branchId, account.branchId), eq(A.status, "live"), eq(A.answerUnclaimed, true)))
      .limit(1);
    return agent && (await agentOnDuty(ctx.db, agent)) ? agent.name : null;
  }

  async function logoOf(account: WebchatAccount) {
    const f = schema.storedFile;
    const [logo] = await ctx.db
      .select({ key: f.storageKey, mimeType: f.mimeType })
      .from(schema.branch)
      .innerJoin(f, eq(f.id, schema.branch.logoFileId))
      .where(eq(schema.branch.id, account.branchId))
      .limit(1);
    return logo ? fileUrl(ctx, logo.key, logo.mimeType, "logo") : null;
  }

  app.get("/messages", async (c) => {
    const who = await find.visitor(c);
    if (!who) return gone(c);
    const chat = await visitorChat(ctx, who.account, who.visitorId);
    if (!chat) return c.json({ messages: [], more: false, seenId: null });
    const before = c.req.query("before");
    return c.json({
      ...(await visitorMessages(ctx, chat.id, before)),
      seenId: chat.providerReadMessageId,
    });
  });

  app.post("/messages", async (c) => {
    const who = await find.visitor(c);
    if (!who) return gone(c);
    const { account, visitorId } = who;
    const parsed = messageBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, 422, "invalid_input", "That message can't be sent.");
    const said = parsed.data;
    const address = visitorOf(c);
    const day = 86_400;
    const full = await over(c, [
      { key: `web-visitor-m:${visitorId}`, max: webchatLimits.visitorMinute, seconds: 60 },
      { key: `web-visitor-d:${visitorId}`, max: webchatLimits.visitorDay, seconds: day },
      { key: `web-address-m:${account.id}:${address}`, max: webchatLimits.addressMinute, seconds: 60 },
      { key: `web-address-d:${account.id}:${address}`, max: webchatLimits.addressDay, seconds: day },
      { key: `web-channel:${account.id}`, max: webchatLimits.channelDay, seconds: day },
    ]);
    if (full) return full;

    const chat = await visitorChat(ctx, account, visitorId);
    const about = { name: null as string | null, email: null as string | null, phone: null as string | null };
    if (!chat) {
      const many = await over(c, [
        {
          key: `web-new:${account.id}:${address}`,
          max: webchatLimits.newChatsPerAddressHour,
          seconds: 3600,
        },
      ]);
      if (many) return many;
      const { ask } = webchatSettings(account.providerMeta);
      const wrong = (field: string, message: string) =>
        c.json({ error: "check_details", field, message }, 422);
      if (ask.name !== "no") about.name = said.about?.name || null;
      if (ask.email !== "no" && said.about?.email) {
        const email = said.about.email.toLowerCase();
        if (!z.email().safeParse(email).success) return wrong("email", "Check the email address.");
        about.email = email;
      }
      if (ask.phone !== "no" && said.about?.phone) {
        about.phone = readPhone(said.about.phone);
        if (!about.phone) return wrong("phone", "Start with your country code, like +971 50 123 4567.");
      }
      for (const [field, name] of [
        ["name", "your name"],
        ["email", "your email address"],
        ["phone", "your phone number"],
      ] as const)
        if (ask[field] === "required" && !about[field]) return wrong(field, `Please add ${name}.`);
    }

    const at = new Date().toISOString();
    let message: WebchatPayload["message"];
    if (said.tap) {
      const M = schema.message;
      const [offered] = chat
        ? await ctx.db
            .select({ content: M.content, externalId: M.externalId })
            .from(M)
            .where(
              and(eq(M.id, said.tap.messageId), eq(M.conversationId, chat.id), eq(M.direction, "outbound")),
            )
            .limit(1)
        : [];
      // The words come from what we offered, not from the browser.
      const option = offered
        ? offeredOptions(offered.content).find((o) => o.id === said.tap?.optionId)
        : null;
      if (!offered?.externalId || !option)
        return fail(c, 409, "choice_gone", "That choice isn't there any more. Type your answer instead.");
      const list = (offered.content as { kind?: string }).kind === "list";
      message = { id: said.id, at, type: "tap", list, option, replyTo: offered.externalId };
    } else if (said.file) {
      const file = unseal<Upload>(secret, "upload", said.file);
      if (file?.visitor !== visitorId)
        return fail(c, 422, "file_gone", "That file is no longer there. Add it again.");
      message = {
        id: said.id,
        at,
        type: file.mimeType.startsWith("image/") ? "image" : "document",
        caption: said.text || null,
        file: { id: file.id, mimeType: file.mimeType, sha256: file.sha256, name: file.name },
      };
    } else {
      if (!said.text) return fail(c, 422, "invalid_input", "Write a message first.");
      message = { id: said.id, at, type: "text", text: said.text };
    }

    const payload: WebchatPayload = {
      object: "webchat",
      account: account.externalId,
      visitor: { id: visitorId, ...about },
      message,
      page: pageOf(said.page, webchatSettings(account.providerMeta).sites),
    };
    const id = newId("webhookEvent");
    const stored = await ctx.db
      .insert(schema.webhookEvent)
      .values({
        id,
        provider: "webchat",
        object: "webchat",
        dedupeKey: createHash("sha256").update(`${account.id}:${visitorId}:${said.id}`).digest("hex"),
        payload,
      })
      .onConflictDoNothing()
      .returning({ id: schema.webhookEvent.id });
    if (stored.length)
      await enqueue(ctx.queues.webhooks, "webchat", { eventId: id }, { jobId: id, ...webhookJobOptions });
    return c.json({ at }, 202);
  });

  // Pictures and PDFs only: what a customer sends a business, and nothing a teammate could open by mistake.
  app.post("/files", async (c) => {
    const who = await find.visitor(c);
    if (!who) return gone(c);
    const { account, visitorId } = who;
    const full = await over(c, [
      { key: `web-files:${visitorId}`, max: webchatLimits.filesPerVisitorHour, seconds: 3600 },
      {
        key: `web-files-a:${account.id}:${visitorOf(c)}`,
        max: webchatLimits.filesPerAddressHour,
        seconds: 3600,
      },
    ]);
    if (full) return full;
    const file = (await c.req.formData().catch(() => null))?.get("file");
    if (!(file instanceof File) || !file.size)
      return fail(c, 422, "invalid_input", "That file can't be read.");
    if (file.size > webchatLimits.fileBytes)
      return fail(c, 413, "file_too_large", "Files can be up to 10 MB.");
    let bytes = new Uint8Array(await file.arrayBuffer());
    let mimeType = kindOf(bytes);
    if (!mimeType) return fail(c, 415, "unsupported_file", "Send a photo (JPG, PNG, WebP) or a PDF.");
    if (mimeType.startsWith("image/")) {
      try {
        const small = await shrinkPhoto(bytes, mimeType);
        if (small) ({ bytes, mimeType } = small);
      } catch {
        return fail(c, 422, "invalid_input", "That picture can't be read.");
      }
    }
    try {
      const { file: stored } = await storeFile(ctx.db, fileStorage(), {
        organizationId: account.organizationId,
        bytes,
        mimeType,
        newId: () => newId("storedFile"),
        quota: "count",
      });
      if (mimeType.startsWith("image/") && !stored.previewKey)
        await enqueue(
          ctx.queues.previews,
          "preview",
          { fileId: stored.id },
          { jobId: `preview_${stored.id}`, attempts: 2 },
        );
      const upload: Upload = {
        visitor: visitorId,
        id: stored.id,
        mimeType,
        sha256: createHash("sha256").update(bytes).digest("base64"),
        name: file.name.replace(/[\r\n"\\/]/g, "").slice(-120) || "file",
      };
      return c.json({ file: seal(secret, "upload", upload) }, 201);
    } catch (err) {
      reportError(err, { area: "website chat", orgId: account.organizationId, group: "visitor file" });
      return busy(c);
    }
  });

  // They have the chat in front of them: the team's ticks turn to "read".
  app.post("/seen", async (c) => {
    const who = await find.visitor(c);
    if (!who) return gone(c);
    const body = z.object({ id: z.string().max(40) }).safeParse(await c.req.json().catch(() => null));
    const chat = body.success ? await visitorChat(ctx, who.account, who.visitorId) : null;
    if (!body.success || !chat) return c.body(null, 204);
    const M = schema.message;
    const [upTo] = await ctx.db
      .select({ sentAt: M.sentAt })
      .from(M)
      .where(and(eq(M.id, body.data.id), eq(M.conversationId, chat.id)))
      .limit(1);
    if (!upTo) return c.body(null, 204);
    const now = new Date();
    const read = await ctx.db
      .update(M)
      .set({
        status: "read",
        readAt: now,
        deliveredAt: sql`coalesce(${M.deliveredAt}, ${now.toISOString()}::timestamptz at time zone 'utc')`,
      })
      .where(
        and(
          eq(M.conversationId, chat.id),
          eq(M.direction, "outbound"),
          inArray(M.status, ["accepted", "sent", "delivered"]),
          sql`${M.type} <> 'note'`,
          lte(M.sentAt, upTo.sentAt),
        ),
      )
      .returning({ id: M.id, deliveredAt: M.deliveredAt });
    for (const r of read)
      await publishInboxEvent(ctx.redis, chat.organizationId, {
        type: "message.updated",
        conversationId: chat.id,
        branchId: chat.branchId,
        messageId: r.id,
        tick: {
          status: "read",
          deliveredAt: (r.deliveredAt ?? now).toISOString(),
          readAt: now.toISOString(),
        },
      });
    return c.body(null, 204);
  });

  // Only used when files are on this machine's disk (development): S3 gives links of its own.
  app.get("/file/:sealed", async (c) => {
    const file = unseal<{ key: string; type: string; name: string; inline: boolean }>(
      secret,
      "file",
      c.req.param("sealed"),
    );
    if (!file) return fail(c, 404, "not_found");
    const bytes = await fileStorage().get(file.key);
    return c.body(new Uint8Array(bytes).buffer as ArrayBuffer, 200, {
      "content-type": file.type,
      "content-disposition": `${file.inline ? "inline" : "attachment"}; filename="${encodeURIComponent(file.name)}"`,
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    });
  });

  return app;
}

/** What a file is by its first bytes, whatever its name says. Null for anything we don't take. */
function kindOf(b: Uint8Array): string | null {
  const at = (from: number, s: string) => [...s].every((ch, i) => b[from + i] === ch.charCodeAt(0));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && at(1, "PNG")) return "image/png";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(0, "GIF8")) return "image/gif";
  return at(0, "%PDF-") ? "application/pdf" : null;
}

/**
 * The page they wrote from, without what may be private after "?" and "#". Only one of the business's own:
 * the team sees it as a link.
 */
function pageOf(
  page: { url: string; title?: string | null } | undefined,
  sites: string[],
): WebchatPayload["page"] {
  if (!page || !/^https?:\/\//i.test(page.url) || !siteAllowed(sites, page.url)) return null;
  try {
    const u = new URL(page.url);
    return { url: `${u.origin}${u.pathname}`.slice(0, 500), title: page.title?.trim().slice(0, 150) || null };
  } catch {
    return null;
  }
}
