import { costMicros, type ModelCaller } from "@relay/agent";
import { GraphError, parseCallTranscript } from "@relay/channels";
import { newId, type Publisher, publishInboxEvent } from "@relay/core";
import { aiCredits, type createDb, eq, recordAiUsage, schema } from "@relay/db";
import { type Job, type Queue, UnrecoverableError } from "bullmq";
import { accountRef, channels } from "../channels/registry";
import type { MediaJob } from "../channels/webhooks";

type Db = ReturnType<typeof createDb>["db"];

/*
 * What WhatsApp records of a call, kept in Relay: the transcript (fetched once, trimmed, stored on the
 * call) and a short AI summary with next steps. The audio itself is a file on the call's chat entry,
 * downloaded by the usual media job.
 */

const SUMMARY_SYSTEM = `You summarise a phone call between a business and its customer for the business's team.
Reply with JSON only: {"summary": "...", "nextSteps": ["...", "..."]}.
- summary: 2 to 4 plain sentences: why they talked, what was agreed or asked, anything left open.
- nextSteps: 0 to 4 short actions for the team (empty when nothing is left to do).
- Write in the language the call was in. Never invent details that aren't in the transcript.`;

export function createCallFiles({
  db,
  redis,
  mediaQueue,
  callModel,
  model,
  monthlyCredits,
}: {
  db: Db;
  redis: Publisher;
  mediaQueue: Queue<MediaJob>;
  /** Null without an AI key: calls are transcribed but not summarised. */
  callModel: ModelCaller | null;
  model: string;
  monthlyCredits: number;
}) {
  async function callWithChat(callId: string) {
    const [row] = await db
      .select({ call: schema.call, account: schema.channelAccount })
      .from(schema.call)
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.call.channelAccountId))
      .where(eq(schema.call.id, callId))
      .limit(1);
    return row ?? null;
  }

  /** Writes into the call's chat entry and tells open inboxes. */
  async function touchEntry(call: typeof schema.call.$inferSelect, extra: Record<string, unknown>) {
    if (!call.messageId) return;
    const [msg] = await db
      .select({ content: schema.message.content })
      .from(schema.message)
      .where(eq(schema.message.id, call.messageId))
      .limit(1);
    await db
      .update(schema.message)
      .set({ content: { ...(msg?.content ?? {}), ...extra } })
      .where(eq(schema.message.id, call.messageId));
    await publishInboxEvent(redis, call.organizationId, {
      type: "message.updated",
      conversationId: call.conversationId,
      branchId: call.branchId,
      messageId: call.messageId,
    });
  }

  /** Fetches the transcript file from the channel, keeps it on the call, then asks for a summary. */
  async function transcript(job: Job<MediaJob>) {
    const { callId, providerMediaId } = job.data;
    if (!callId || !providerMediaId) return;
    const row = await callWithChat(callId);
    if (!row || row.call.transcript) return;
    const adapter = channels().get(row.account.type);
    if (!adapter?.fetchMedia) throw new UnrecoverableError(`No media download for ${row.account.type}`);
    let file: { bytes: Uint8Array };
    try {
      file = await adapter.fetchMedia(accountRef(row.account), providerMediaId, 2 * 1024 * 1024);
    } catch (err) {
      if (err instanceof GraphError && (err.kind === "permanent" || err.kind === "authFailed"))
        throw new UnrecoverableError(err.message);
      throw err;
    }
    const parsed = parseCallTranscript(JSON.parse(new TextDecoder().decode(file.bytes)));
    const [saved] = await db
      .update(schema.call)
      .set({ transcript: parsed, updatedAt: new Date() })
      .where(eq(schema.call.id, callId))
      .returning();
    if (!saved) return;
    await touchEntry(saved, { transcriptReady: true });
    if (parsed.lines.length && callModel)
      await mediaQueue.add(
        "call-summary",
        { callId },
        {
          jobId: `summary_${callId}`,
          attempts: 3,
          backoff: { type: "exponential", delay: 10_000 },
          removeOnComplete: true,
        },
      );
  }

  /** A short summary with next steps, from the transcript. Skipped when the AI allowance is used up. */
  async function summary(job: Job<MediaJob>) {
    const callId = job.data.callId;
    if (!callId || !callModel) return;
    const row = await callWithChat(callId);
    const t = row?.call.transcript;
    if (!row || !t?.lines.length || row.call.summary) return;
    const credits = await aiCredits(db, row.call.organizationId, monthlyCredits);
    if (credits.left <= 0) return;
    const said = t.lines
      .map((l) => `${l.speaker === "business" ? "Business" : "Customer"}: ${l.text}`)
      .join("\n")
      .slice(0, 24_000);
    const res = await callModel({
      model,
      system: SUMMARY_SYSTEM,
      messages: [{ role: "user", content: `Transcript (${t.language ?? "language unknown"}):\n${said}` }],
      tools: [],
    });
    const out = parseSummary(res.text);
    if (!out) throw new Error("The model's summary wasn't JSON");
    const value = {
      text: out.summary,
      nextSteps: out.nextSteps,
      model: res.model,
      at: new Date().toISOString(),
    };
    const [saved] = await db
      .update(schema.call)
      .set({ summary: value, updatedAt: new Date() })
      .where(eq(schema.call.id, callId))
      .returning();
    await recordAiUsage(db, {
      id: newId("aiUsage"),
      organizationId: row.call.organizationId,
      branchId: row.call.branchId,
      conversationId: row.call.conversationId,
      stepKey: `summary_${callId}`,
      kind: "summary",
      model: res.model,
      inputTokens: res.usage.inputTokens,
      cachedTokens: res.usage.cachedTokens,
      outputTokens: res.usage.outputTokens,
      costMicros: costMicros(res.model, res.usage),
      credits: 1,
      latencyMs: res.latencyMs,
    });
    if (saved) await touchEntry(saved, { summary: value.text });
  }

  return { transcript, summary };
}

/** The model's JSON answer; tolerates a code fence or text around it. */
export function parseSummary(text: string): { summary: string; nextSteps: string[] } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const j = JSON.parse(text.slice(start, end + 1)) as { summary?: unknown; nextSteps?: unknown };
    const summary = typeof j.summary === "string" ? j.summary.trim() : "";
    if (!summary) return null;
    const nextSteps = Array.isArray(j.nextSteps)
      ? j.nextSteps.filter((s): s is string => typeof s === "string" && !!s.trim()).slice(0, 4)
      : [];
    return { summary, nextSteps };
  } catch {
    return null;
  }
}
