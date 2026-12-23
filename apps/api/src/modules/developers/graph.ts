import { randomBytes } from "node:crypto";
import {
  linkDetails,
  messagePreview,
  newId,
  publishInboxEvent,
  type TemplateContent,
  templateMessageContent,
} from "@relay/core";
import { and, eq, isNull, schema, sql } from "@relay/db";
import { reportError } from "@relay/errors";
import { type Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { accountRef } from "../../channels";
import type { AppContext } from "../../context";
import { ensureDirectChat } from "../conversations/start";
import { hashApiKey } from "./keys";

/** Meta pages with `access_token` in the URL; that token controls the whole WhatsApp account and must
 * never leave Relay. Drop every `access_token` key and strip it from any paging link before replying. */
function stripMetaTokens(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripMetaTokens);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === "access_token") continue;
      if ((k === "next" || k === "previous") && typeof v === "string") {
        try {
          const u = new URL(v);
          u.searchParams.delete("access_token");
          out[k] = u.toString();
        } catch {
          out[k] = v;
        }
      } else out[k] = stripMetaTokens(v);
    }
    return out;
  }
  return value;
}

/*
 * Relay's Meta-compatible API. An app that already talks to WhatsApp's Cloud API changes two things:
 *   https://graph.facebook.com/v23.0/…   →   https://<relay>/api/graph/v23.0/…
 *   Authorization: Bearer <Meta token>   →   Authorization: Bearer rly_live_…   (Settings → Developers)
 * Paths, bodies, answers and errors are Meta's own. Relay swaps in the number's token, so the message
 * goes out on (and Meta bills) the business's own WhatsApp account.
 *   POST /:version/:phoneNumberId/messages          send (text, media, templates, read receipts…)
 *   POST /:version/:phoneNumberId/media             upload a file to send later
 *   GET  /:version/:wabaId/message_templates        the account's templates
 * Each key works for its own number only. Messages sent to one person are also saved in that chat in
 * the inbox ("Sent by API"); authentication codes are never stored.
 */

type Key = {
  id: string;
  name: string;
  organizationId: string;
  channel: typeof schema.channelAccount.$inferSelect;
};
type Env = { Variables: { key: Key } };

/** An error in Meta's own shape, so the app's existing error handling keeps working. */
function metaError(
  c: Context,
  status: ContentfulStatusCode,
  code: number,
  message: string,
  type = "OAuthException",
) {
  return c.json(
    { error: { message, type, code, fbtrace_id: `relay_${randomBytes(9).toString("base64url")}` } },
    status,
  );
}

const versionPattern = /^v\d{1,2}\.\d$/;

export function developerGraphRoutes(ctx: AppContext) {
  const app = new Hono<Env>();
  const k = schema.apiKey;
  const ca = schema.channelAccount;

  // The key: from "Authorization: Bearer …", or ?access_token= like Meta also takes.
  app.use(async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.match(/^Bearer\s+(\S+)$/i)?.[1] ?? c.req.query("access_token") ?? "";
    if (!token.startsWith("rly_"))
      return metaError(
        c,
        401,
        190,
        "Invalid OAuth access token - Use a Relay API key (Settings → Developers).",
      );
    const [row] = await ctx.db
      .select({ id: k.id, name: k.name, organizationId: k.organizationId, channel: ca })
      .from(k)
      .innerJoin(ca, eq(ca.id, k.channelAccountId))
      .where(and(eq(k.hash, hashApiKey(token)), isNull(k.revokedAt)))
      .limit(1);
    if (!row)
      return metaError(
        c,
        401,
        190,
        "Invalid OAuth access token - This API key was revoked or doesn't exist.",
      );
    if (row.channel.status !== "active")
      return metaError(
        c,
        400,
        131031,
        `The WhatsApp number ${row.channel.displayPhone ?? row.channel.displayName} isn't active in Relay. Check Settings → Channels.`,
      );
    c.set("key", row);
    // Last used, at most once a minute per key.
    ctx.db
      .update(k)
      .set({ lastUsedAt: new Date() })
      .where(
        and(
          eq(k.id, row.id),
          sql`(${k.lastUsedAt} is null or ${k.lastUsedAt} < now() - interval '1 minute')`,
        ),
      )
      .catch((err) => console.warn("api key last used", err));
    await next();
  });

  const notYours = (c: Context, id: string) =>
    metaError(
      c,
      400,
      100,
      `Unsupported request - Object with ID '${id}' does not exist or this API key can't use it. Each key works with its own WhatsApp number only.`,
      "GraphMethodException",
    );

  /** Sends the request on to Meta with the number's own token and passes Meta's answer back as it is. */
  async function forward(
    c: Context<Env>,
    method: "GET" | "POST",
    path: string,
    body?: { bytes: ArrayBuffer; contentType: string },
  ): Promise<{ status: number; json: Record<string, unknown> } | Response> {
    const version = c.req.param("version") ?? "";
    if (!versionPattern.test(version)) return metaError(c, 400, 2500, `Unknown path components: /${version}`);
    const token = tokenOf(c.var.key.channel);
    const query = new URL(c.req.url).searchParams;
    query.delete("access_token");
    // Graph's method override would let a read key turn into a write (e.g. delete a template).
    query.delete("method");
    const qs = query.toString();
    const url = `${ctx.config.META_GRAPH_URL.replace(/\/$/, "")}/${version}/${path}${qs ? `?${qs}` : ""}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body ? { "content-type": body.contentType } : {}),
        },
        body: body?.bytes,
        signal: AbortSignal.timeout(Math.max(ctx.config.META_GRAPH_TIMEOUT_MS, 30_000)),
      });
    } catch (err) {
      console.warn("developer api: meta unreachable", (err as Error).message);
      return metaError(
        c,
        503,
        2,
        "Service temporarily unavailable - Meta didn't answer. Try again.",
        "OAuthException",
      );
    }
    const text = await res.text();
    let json: Record<string, unknown>;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      return metaError(c, 502, 2, "Service temporarily unavailable - Meta sent an unexpected answer.");
    }
    return { status: res.status, json: stripMetaTokens(json) as Record<string, unknown> };
  }

  app.post("/:version/:id/messages", async (c) => {
    const key = c.var.key;
    if (c.req.param("id") !== key.channel.externalId) return notYours(c, c.req.param("id"));
    let raw: string;
    let body: Record<string, unknown>;
    try {
      raw = await c.req.text();
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return metaError(c, 400, 100, "(#100) The request body must be JSON.");
    }
    const out = await forward(c, "POST", `${key.channel.externalId}/messages`, {
      bytes: new TextEncoder().encode(raw).buffer as ArrayBuffer,
      contentType: "application/json",
    });
    if (out instanceof Response) return out;
    if (out.status >= 200 && out.status < 300)
      await recordSent(ctx, key, body, out.json).catch((err) =>
        // The message went out; failing to show it in the inbox must not fail the app's request.
        reportError(err, { area: "developer api", orgId: key.organizationId, group: "sent but not saved" }),
      );
    return c.json(out.json, out.status as ContentfulStatusCode);
  });

  app.post("/:version/:id/media", async (c) => {
    const key = c.var.key;
    if (c.req.param("id") !== key.channel.externalId) return notYours(c, c.req.param("id"));
    const contentType = c.req.header("content-type") ?? "";
    if (!contentType.startsWith("multipart/form-data"))
      return metaError(c, 400, 100, "(#100) Upload the file as multipart/form-data.");
    const out = await forward(c, "POST", `${key.channel.externalId}/media`, {
      bytes: await c.req.arrayBuffer(),
      contentType,
    });
    if (out instanceof Response) return out;
    return c.json(out.json, out.status as ContentfulStatusCode);
  });

  app.get("/:version/:id/message_templates", async (c) => {
    const key = c.var.key;
    const wabaId = (key.channel.providerMeta as { wabaId?: string }).wabaId;
    if (!wabaId || c.req.param("id") !== wabaId) return notYours(c, c.req.param("id"));
    const out = await forward(c, "GET", `${wabaId}/message_templates`);
    if (out instanceof Response) return out;
    return c.json(out.json, out.status as ContentfulStatusCode);
  });

  app.all("*", (c) =>
    metaError(
      c,
      400,
      100,
      "Unsupported request - Relay's API supports POST /{phone-number-id}/messages, POST /{phone-number-id}/media and GET /{waba-id}/message_templates.",
      "GraphMethodException",
    ),
  );

  return app;
}

/** The number's own Meta token (decrypted only here, never sent anywhere but Meta). */
function tokenOf(channel: typeof schema.channelAccount.$inferSelect): string {
  return (accountRef(channel).credentials as { accessToken?: string }).accessToken ?? "";
}

const digits = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** Message types that are kept in the inbox. Read receipts, reactions and typing are not messages. */
const kept = new Set([
  "text",
  "template",
  "image",
  "video",
  "audio",
  "document",
  "sticker",
  "location",
  "contacts",
  "interactive",
]);

/**
 * Saves a message the app just sent in that person's chat, so the team sees it. New chats start
 * closed (codes and alerts need nobody); a reply from the customer opens it as usual. Delivery
 * and read ticks arrive through the normal webhooks, matched by the message id.
 */
async function recordSent(
  ctx: AppContext,
  key: Key,
  body: Record<string, unknown>,
  answer: Record<string, unknown>,
) {
  const wamid = str(obj((answer.messages as unknown[] | undefined)?.[0]).id);
  if (!wamid || body.recipient_type === "group") return;
  const type = str(body.type) ?? "text";
  if (!kept.has(type)) return;
  const phone = digits(obj((answer.contacts as unknown[] | undefined)?.[0]).wa_id) || digits(body.to);
  if (phone.length < 8) return;
  const { channel } = key;
  const chat = await ensureDirectChat(ctx.db, {
    orgId: key.organizationId,
    branchId: channel.branchId,
    channel,
    phone,
    assignedUserId: null,
    source: "api",
    newChatStatus: "closed",
  });
  if (!chat.ok) return;
  const content: Record<string, unknown> = {
    ...(await contentOf(ctx, key.organizationId, type, body)),
    api: { keyId: key.id, keyName: key.name },
  };
  const now = new Date();
  const cv = schema.conversation;
  const inserted = await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .insert(schema.message)
      .values({
        id: newId("message"),
        organizationId: key.organizationId,
        conversationId: chat.conversationId,
        channelAccountId: channel.id,
        direction: "outbound",
        senderType: "system",
        type: content.type as string,
        content,
        externalId: wamid,
        status: "accepted",
        sentAt: now,
        acceptedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: schema.message.id });
    if (!rows.length) return false;
    await tx
      .update(cv)
      .set({
        lastMessageAt: now,
        lastMessagePreview: messagePreview(content.type as string, content, "outbound", "API"),
        updatedAt: now,
      })
      .where(eq(cv.id, chat.conversationId));
    return true;
  });
  if (inserted)
    await publishInboxEvent(ctx.redis, key.organizationId, {
      type: "conversation.updated",
      conversationId: chat.conversationId,
      branchId: channel.branchId,
    }).catch(() => {});
}

/** The sent message in Relay's own shape, for the chat bubble. Files sent by the app aren't copied. */
async function contentOf(
  ctx: AppContext,
  orgId: string,
  type: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const part = obj(body[type]);
  switch (type) {
    case "text":
      return { type: "text", text: str(part.body) ?? "" };
    case "image":
    case "video":
    case "audio":
    case "document":
    case "sticker":
      return {
        type,
        media: { caption: str(part.caption), fileName: str(part.filename) },
        // There's no copy in Relay: the bubble says what was sent instead of a preview.
        notStored: true,
      };
    case "location":
      return {
        type: "location",
        latitude: Number(part.latitude) || 0,
        longitude: Number(part.longitude) || 0,
        name: str(part.name),
        address: str(part.address),
      };
    case "contacts":
      return { type: "contacts", contacts: Array.isArray(body.contacts) ? body.contacts : [] };
    case "interactive":
      return {
        type: "text",
        text: str(obj(part.body).text) ?? "Interactive message",
      };
    case "template":
      return templateContent(ctx, orgId, part);
    default:
      return { type: "unsupported", reason: "api" };
  }
}

/**
 * A template the app sent. When Relay knows it (same name and language), the bubble shows its text
 * with the details filled in. Authentication codes are replaced with dots and never stored; a template
 * Relay doesn't know keeps no details at all, since one of them could be a code.
 */
async function templateContent(ctx: AppContext, orgId: string, part: Record<string, unknown>) {
  const name = str(part.name) ?? "";
  const language = str(obj(part.language).code) ?? "en";
  const t = schema.messageTemplate;
  const [template] = name
    ? await ctx.db
        .select()
        .from(t)
        .where(and(eq(t.organizationId, orgId), eq(t.slug, name), eq(t.language, language)))
        .limit(1)
    : [];
  if (!template)
    return {
      type: "template",
      name,
      language,
      templateName: name,
      body: `Template "${name}" (${language})`,
      values: {},
      auth: false,
    };
  const tc = template.content as TemplateContent;
  const values: Record<string, string> = {};
  if (tc.auth) values.code = "••••••";
  else {
    const components = Array.isArray(part.components) ? (part.components as unknown[]) : [];
    const bodyParams = components
      .map(obj)
      .filter((p) => str(p.type)?.toLowerCase() === "body")
      .flatMap((p) => (Array.isArray(p.parameters) ? (p.parameters as unknown[]).map(obj) : []));
    const messageNames = template.variables.map((v) => v.name).filter((n) => !/^link_\d+$/.test(n));
    bodyParams.forEach((p, i) => {
      const value = str(p.text) ?? "";
      const named = str(p.parameter_name);
      const key = named ?? messageNames[i] ?? String(i + 1);
      values[key.toLowerCase()] = value;
    });
    // A dynamic link's value (Meta's url button by index) is kept as link_1, link_2…
    const links = linkDetails(tc);
    for (const p of components.map(obj)) {
      if (str(p.type)?.toLowerCase() !== "button" || str(p.sub_type)?.toLowerCase() !== "url") continue;
      const link = links.find((l) => String(l.index) === String(p.index));
      const param = Array.isArray(p.parameters) ? obj((p.parameters as unknown[])[0]) : {};
      if (link) values[link.name] = str(param.text) ?? "";
    }
  }
  return templateMessageContent(template, values);
}
