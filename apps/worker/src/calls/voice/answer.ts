import {
  type AgentProfile,
  type Embedder,
  realtimeCostMicros,
  realtimeCredits,
  realtimeModel,
  realtimeSession,
  searchTerms,
  voicePrompt,
} from "@relay/agent";
import { answerCall, type CallRecording, createGraphClient, terminateCall } from "@relay/channels";
import { messagePreview, newId, type Publisher, publishInboxEvent } from "@relay/core";
import { withinAgentHours } from "@relay/core/agents";
import { aiCredits, and, type createDb, eq, planOf, recordAiUsage, schema, searchKnowledge } from "@relay/db";
import type { Job, Queue } from "bullmq";
import { accountRef } from "../../channels/registry";
import type { MediaJob } from "../../channels/webhooks";
import { type BridgeEnd, type BridgeLine, startBridge } from "./bridge";
import { liveBridges } from "./registry";

type Db = ReturnType<typeof createDb>["db"];
type Call = typeof schema.call.$inferSelect;

/** How long a customer's call can still be picked up after it started ringing. */
const RING_MS = 50_000;
/** "When nobody answers": the team's browsers ring this long first. */
export const AGENT_PICKUP_DELAY_MS = 20_000;

export type VoiceAnswerEnv = {
  OPENAI_API_KEY?: string;
  META_GRAPH_URL: string;
  META_GRAPH_VERSION: string;
  META_APP_ID?: string;
  VOICE_PUBLIC_IP?: string;
  VOICE_PORT_RANGE?: string;
};

/**
 * The AI agent answers a ringing WhatsApp call by voice (OpenAI Realtime, through the bridge). The call
 * is claimed the way a teammate's Answer claims it, so a person or the agent picks up, never both.
 */
export function createVoiceAnswer({
  db,
  redis,
  mediaQueue,
  env,
  embed,
  monthlyCredits,
}: {
  db: Db;
  redis: Publisher;
  mediaQueue: Queue<MediaJob>;
  env: VoiceAnswerEnv;
  embed: Embedder | null;
  monthlyCredits: number;
}) {
  const graph = createGraphClient({
    baseUrl: env.META_GRAPH_URL,
    version: env.META_GRAPH_VERSION,
    timeoutMs: 15_000,
    appId: env.META_APP_ID,
  });
  const ports = env.VOICE_PORT_RANGE?.split("-").map(Number) as [number, number] | undefined;

  /** Tells open inboxes the call and its chat entry changed. */
  async function announce(call: Call) {
    await publishInboxEvent(redis, call.organizationId, {
      type: "call.updated",
      conversationId: call.conversationId,
      branchId: call.branchId,
      channelId: call.channelAccountId,
      callId: call.id,
      status: call.status,
      direction: call.direction,
    });
    if (call.messageId)
      await publishInboxEvent(redis, call.organizationId, {
        type: "message.updated",
        conversationId: call.conversationId,
        branchId: call.branchId,
        messageId: call.messageId,
      });
  }

  async function writeEntry(call: Call, extra: Record<string, unknown>) {
    if (!call.messageId) return;
    const [msg] = await db
      .select({ content: schema.message.content, sentAt: schema.message.sentAt })
      .from(schema.message)
      .where(eq(schema.message.id, call.messageId))
      .limit(1);
    const content = {
      ...(msg?.content ?? {}),
      type: "call",
      status: call.status,
      durationSec: call.durationSec,
      ...extra,
    };
    await db.update(schema.message).set({ content }).where(eq(schema.message.id, call.messageId));
    await db
      .update(schema.conversation)
      .set({ lastMessagePreview: messagePreview("call", content, call.direction), updatedAt: new Date() })
      .where(eq(schema.conversation.id, call.conversationId));
  }

  return async function voiceAnswer(job: Job<MediaJob>) {
    const callId = job.data.callId;
    const agentId = job.data.agentId;
    if (!callId || !agentId || !env.OPENAI_API_KEY) return;

    const [row] = await db
      .select({
        call: schema.call,
        account: schema.channelAccount,
        agent: schema.aiAgent,
        org: schema.organization,
      })
      .from(schema.call)
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.call.channelAccountId))
      .innerJoin(schema.aiAgent, eq(schema.aiAgent.id, agentId))
      .innerJoin(schema.organization, eq(schema.organization.id, schema.call.organizationId))
      .where(eq(schema.call.id, callId))
      .limit(1);
    if (!row) return;
    const { call, account, agent, org } = row;
    if (call.status !== "ringing" || !call.offerSdp) return; // a teammate answered, or it's over
    if (Date.now() - call.ringingAt.getTime() > RING_MS) return;
    if (
      agent.status !== "live" ||
      agent.answerCalls === "off" ||
      agent.organizationId !== call.organizationId
    )
      return;
    if (!withinAgentHours(agent.hours)) return;
    // The plan must include the agent answering calls (and recording, to record).
    const plan = await planOf(db, call.organizationId);
    if (!plan.features.aiCalls) return;
    if ((await aiCredits(db, call.organizationId, monthlyCredits)).left <= 0) return;

    // Claim it, exactly like a teammate's Answer.
    const [claimed] = await db
      .update(schema.call)
      .set({
        status: "connecting",
        answeredByAgentId: agent.id,
        answeredAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(schema.call.id, call.id), eq(schema.call.status, "ringing")))
      .returning();
    if (!claimed) return;

    const [contact] = claimed.contactId
      ? await db
          .select({ name: schema.contact.name })
          .from(schema.contact)
          .where(eq(schema.contact.id, claimed.contactId))
          .limit(1)
      : [];
    const profile: AgentProfile = {
      name: agent.name,
      role: agent.role,
      businessName: org.name,
      instructions: agent.instructions,
      tone: agent.tone,
      languages: agent.languages,
      handoffWhen: agent.handoff.when,
    };
    const timezone = agent.hours?.timezone ?? "Asia/Dubai";
    const now = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date());
    const settings = account.settings.callRecording;
    const record: CallRecording | null =
      settings?.enabled && plan.features.callRecording
        ? { recording: true, transcription: true, purpose: settings.purpose, language: settings.language }
        : null;
    const token = accountRef(account).credentials.accessToken;
    const answeredBy = { name: agent.name, ai: true };
    let handedOver = false;

    const finish = async (r: {
      reason: BridgeEnd;
      lines: BridgeLine[];
      usage: Parameters<typeof realtimeCostMicros>[1];
      seconds: number;
    }) => {
      liveBridges.delete(claimed.id);
      // We hung up (end_call, hand-over, time limit, a failure): tell WhatsApp, which also bills right.
      if (r.reason !== "customer_hung_up")
        await terminateCall(graph, account.externalId, token, claimed.externalId).catch(() => {});
      const lines = r.lines.map((l) => ({ ...l, start: Math.round(l.start), end: Math.round(l.end) }));
      const durationSec = Math.round(r.seconds);
      const [ended] = await db
        .update(schema.call)
        .set({
          status: r.reason === "failed" && durationSec < 3 ? "failed" : "ended",
          endedAt: new Date(),
          durationSec,
          offerSdp: null,
          transcript: lines.length
            ? {
                text: lines
                  .map((l) => `[${l.speaker === "business" ? "Business" : "Customer"}] ${l.text}`)
                  .join("\n"),
                language: null,
                durationSec,
                lines,
              }
            : null,
          updatedAt: new Date(),
        })
        .where(eq(schema.call.id, claimed.id))
        .returning();
      if (ended) {
        await writeEntry(ended, { answeredBy, transcriptReady: lines.length > 0, handedOver });
        await announce(ended);
        if (lines.length)
          await mediaQueue.add(
            "call-summary",
            { callId: ended.id },
            {
              jobId: `summary_${ended.id}`,
              attempts: 3,
              backoff: { type: "exponential", delay: 10_000 },
              removeOnComplete: true,
            },
          );
      }
      await recordAiUsage(db, {
        id: newId("aiUsage"),
        organizationId: claimed.organizationId,
        branchId: claimed.branchId,
        agentId: agent.id,
        conversationId: claimed.conversationId,
        stepKey: `realtime_${claimed.id}`,
        kind: "realtime",
        model: realtimeModel,
        inputTokens: r.usage.audioIn + r.usage.textIn,
        cachedTokens: r.usage.audioInCached + r.usage.textInCached,
        outputTokens: r.usage.audioOut + r.usage.textOut,
        costMicros: realtimeCostMicros(realtimeModel, r.usage),
        credits: realtimeCredits(r.seconds),
        latencyMs: null,
      }).catch((err) => console.warn(`[calls] usage of ${claimed.id}: ${err}`));
      console.info(
        `[calls] ${agent.name} on ${claimed.id}: ${r.reason}, ${durationSec} s, ${lines.length} lines`,
      );
    };

    try {
      const bridge = await startBridge({
        offerSdp: call.offerSdp,
        publicIp: env.VOICE_PUBLIC_IP,
        portRange: ports && ports.length === 2 ? ports : undefined,
        openaiKey: env.OPENAI_API_KEY,
        session: realtimeSession({
          instructions: voicePrompt(profile, { contactName: contact?.name, now }),
          voice: agent.callVoice,
        }),
        sendAnswer: (sdp) =>
          answerCall(graph, account.externalId, token, claimed.externalId, sdp, claimed.id, record),
        onTool: async (name, args) => {
          if (name === "search_knowledge") {
            const query = String(args.query ?? "");
            const embedding =
              embed && query ? ((await embed([query]).catch(() => null))?.embeddings[0] ?? null) : null;
            const hits = await searchKnowledge(db, {
              orgId: claimed.organizationId,
              branchId: claimed.branchId,
              terms: searchTerms(query),
              embedding,
              limit: 4,
            });
            return {
              output: hits.length
                ? hits.map((h) => ({ title: h.title, content: h.content }))
                : { found: "nothing" },
            };
          }
          if (name === "hand_to_person") {
            handedOver = true;
            await db
              .insert(schema.message)
              .values({
                id: newId("message"),
                organizationId: claimed.organizationId,
                conversationId: claimed.conversationId,
                channelAccountId: claimed.channelAccountId,
                direction: "outbound",
                senderType: "ai_agent",
                type: "note",
                content: {
                  type: "note",
                  text: `${agent.name} handed this call over: ${String(args.reason ?? "")}. ${String(args.summary ?? "")}`.trim(),
                  mentions: [],
                  aiAgentId: agent.id,
                  handoff: {
                    reason: String(args.reason ?? ""),
                    summary: String(args.summary ?? ""),
                    call: true,
                  },
                },
                status: "sent",
                automationStepKey: `call_${claimed.id}:handoff:note`,
                sentAt: new Date(),
              })
              .onConflictDoNothing();
            await db
              .update(schema.conversation)
              .set({
                status: "open",
                ...(agent.handoff.assignToUserId ? { assignedUserId: agent.handoff.assignToUserId } : {}),
                updatedAt: new Date(),
              })
              .where(eq(schema.conversation.id, claimed.conversationId));
            await publishInboxEvent(redis, claimed.organizationId, {
              type: "conversation.updated",
              conversationId: claimed.conversationId,
              branchId: claimed.branchId,
            });
            return {
              output: { done: true, say: "A teammate will follow up soon. Say goodbye." },
              after: "handoff",
            };
          }
          if (name === "end_call") return { output: { done: true }, after: "end" };
          return { output: { error: `unknown tool ${name}` } };
        },
        // A recorded call starts with WhatsApp's announcement: the agent waits for it and ignores it.
        announcement: !!record,
        onEnd: (r) => void finish(r),
        log: (m) => console.info(`[calls] ${claimed.id}: ${m}`),
      });
      liveBridges.set(claimed.id, bridge);
      const [active] = await db
        .update(schema.call)
        .set({
          status: "active",
          startedAt: new Date(),
          offerSdp: null,
          recordingRequested: !!record,
          updatedAt: new Date(),
        })
        .where(and(eq(schema.call.id, claimed.id), eq(schema.call.status, "connecting")))
        .returning();
      if (active) {
        await writeEntry(active, { answeredBy });
        await announce(active);
      }
    } catch (err) {
      console.warn(`[calls] ${agent.name} couldn't answer ${claimed.id}: ${(err as Error).message}`);
      // Give it back to the team while it may still be ringing.
      const [back] = await db
        .update(schema.call)
        .set({ status: "ringing", answeredByAgentId: null, answeredAt: null, updatedAt: new Date() })
        .where(and(eq(schema.call.id, claimed.id), eq(schema.call.status, "connecting")))
        .returning();
      if (back) await announce(back);
    }
  };
}
