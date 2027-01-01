import { randomUUID } from "node:crypto";
import {
  aiConfigured,
  anthropicKey,
  costMicros,
  createModelCaller,
  defaultMonthlyCredits,
  type ModelResponse,
  sameNumbers,
  translateMessages,
  translateModels,
  translateReply,
} from "@relay/agent";
import { newId } from "@relay/core";
import { translatableText } from "@relay/core/inbox-format";
import { languageName } from "@relay/core/languages";
import { aiCredits, and, desc, eq, inArray, schema, sql } from "@relay/db";
import { reportError } from "@relay/errors";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { type AccessEnv, fail } from "../branches/access";
import { parseBody } from "../branches/routes";
import { type Conversation, canWork, findConversation } from "./access";

/*
 * Translating a chat, for who may reply in it.
 *   POST /api/conversations/:id/translate        { messageIds, to } what was written, in the reader's language
 *   POST /api/conversations/:id/translate-reply  { text } a reply, in the customer's language; nothing is sent
 * A translation is kept in the message (content.translations), so the whole team gets it and it's paid for once.
 * One AI credit per chat and day, however much is translated.
 */

const SAMPLES = 6;
const m = schema.message;

type Kept = { text: string | null; language: string };
const keptIn = (content: Record<string, unknown>, to: string): Kept | null =>
  (content.translations as Record<string, Kept> | undefined)?.[to] ?? null;

export function registerTranslateRoutes(app: Hono<AccessEnv>, ctx: AppContext) {
  /** The chat, when this person may have it translated now. `paying`: something has to be asked of the AI. */
  async function chatOf(c: Context<AccessEnv>) {
    const conversation = await findConversation(ctx, c.var.access, c.req.param("id") ?? "");
    if (!conversation) return { error: fail(c, 404, "not_found") };
    if (!(await canWork(ctx, c.var.access, conversation)))
      return { error: fail(c, 403, "forbidden", "You can't reply in this conversation.") };
    return { conversation };
  }

  async function refusal(c: Context<AccessEnv>) {
    if (!aiConfigured(ctx.config) && !anthropicKey(ctx.config))
      return fail(c, 422, "ai_not_configured", "The AI isn't set up on this server yet (no AI key).");
    const credits = await aiCredits(ctx.db, c.var.access.orgId, defaultMonthlyCredits);
    if (credits.left < 1)
      return fail(
        c,
        402,
        "no_credits",
        "This month's AI credits are used up. Add credits or wait for next month.",
      );
    return null;
  }

  /** What a call cost. The first one of a chat's day is the credit; its key can only be there once. */
  const counted = (conversation: Conversation) => async (r: ModelResponse) => {
    const row = {
      organizationId: conversation.organizationId,
      branchId: conversation.branchId,
      conversationId: conversation.id,
      kind: "try" as const,
      model: r.model,
      inputTokens: r.usage.inputTokens,
      cachedTokens: r.usage.cachedTokens,
      outputTokens: r.usage.outputTokens,
      costMicros: costMicros(r.model, r.usage),
      latencyMs: r.latencyMs,
    };
    const today = `translate:${conversation.id}:${new Date().toISOString().slice(0, 10)}`;
    const first = await ctx.db
      .insert(schema.aiUsage)
      .values({ ...row, id: newId("aiUsage"), stepKey: today, credits: 1 })
      .onConflictDoNothing({ target: schema.aiUsage.stepKey })
      .returning({ id: schema.aiUsage.id });
    if (!first.length)
      await ctx.db
        .insert(schema.aiUsage)
        .values({ ...row, id: newId("aiUsage"), stepKey: `${today}:${randomUUID()}`, credits: 0 });
  };

  const failed = (c: Context<AccessEnv>, err: unknown) => {
    reportError(err, { area: "ai agent", orgId: c.var.access.orgId, group: "translate" });
    return fail(c, 502, "ai_failed", "The AI didn't answer. Try again in a moment.");
  };

  app.post("/:id/translate", async (c) => {
    const parsed = await parseBody(
      c,
      z.object({
        messageIds: z.array(z.string().max(60)).min(1).max(20),
        to: z.string().refine((l) => !!languageName(l), "unknown language"),
      }),
    );
    if ("error" in parsed) return parsed.error;
    const r = await chatOf(c);
    if (r.error) return r.error;
    const { to, messageIds } = parsed.data;
    const rows = await ctx.db
      .select({ id: m.id, type: m.type, content: m.content })
      .from(m)
      .where(and(eq(m.conversationId, r.conversation.id), inArray(m.id, messageIds)))
      .orderBy(m.sentAt, m.id);
    const translations: Record<string, Kept> = {};
    const open: { id: string; text: string }[] = [];
    for (const row of rows) {
      const content = row.content as Record<string, unknown>;
      const kept = keptIn(content, to);
      const text = translatableText(row.type, content);
      if (kept) translations[row.id] = kept;
      else if (text) open.push({ id: row.id, text });
    }
    if (open.length) {
      const no = await refusal(c);
      if (no) return no;
      try {
        const done = await translateMessages(
          createModelCaller(ctx.config, { cacheKey: "translate" }),
          {
            models: translateModels(),
            to: languageName(to) ?? to,
            messages: open.map((x) => x.text),
          },
          counted(r.conversation),
        );
        for (const [i, one] of done.entries()) {
          const id = open[i]?.id;
          if (!one || !id) continue;
          translations[id] = one;
          // Into what's there now: the message may have been edited or read meanwhile.
          await ctx.db
            .update(m)
            .set({
              content: sql`${m.content} || jsonb_build_object('translations',
                coalesce(${m.content} -> 'translations', '{}'::jsonb) || ${JSON.stringify({ [to]: one })}::jsonb)`,
            })
            .where(and(eq(m.id, id), sql`${m.content} ->> 'deleted' is null`));
        }
      } catch (err) {
        return failed(c, err);
      }
    }
    return c.json({ translations });
  });

  app.post("/:id/translate-reply", async (c) => {
    const parsed = await parseBody(c, z.object({ text: z.string().trim().min(1).max(4096) }));
    if ("error" in parsed) return parsed.error;
    const r = await chatOf(c);
    if (r.error) return r.error;
    const recent = await ctx.db
      .select({ type: m.type, content: m.content })
      .from(m)
      .where(and(eq(m.conversationId, r.conversation.id), eq(m.direction, "inbound")))
      .orderBy(desc(m.sentAt))
      .limit(30);
    const customer = recent
      .map((x) => translatableText(x.type, x.content as Record<string, unknown>))
      .filter((t): t is string => !!t && /\p{L}{2,}/u.test(t))
      .slice(0, SAMPLES)
      .reverse();
    if (!customer.length)
      return fail(c, 422, "no_language", "They haven't written anything yet that shows their language.");
    const no = await refusal(c);
    if (no) return no;
    try {
      const done = await translateReply(
        createModelCaller(ctx.config, { cacheKey: "translate" }),
        { models: translateModels(), reply: parsed.data.text, customer },
        counted(r.conversation),
      );
      return c.json({
        ...done,
        /** A price or a time may have changed on the way: the person should look twice. */
        sameNumbers: done.text === null || sameNumbers(parsed.data.text, done.text),
      });
    } catch (err) {
      return failed(c, err);
    }
  });
}
