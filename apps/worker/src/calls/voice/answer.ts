import {
  type AgentProfile,
  type BookingDeps,
  type CallBooking,
  callHistory,
  callModelFrom,
  callToolNames,
  type Embedder,
  type RunContext,
  realtimeCostMicros,
  realtimeCredits,
  realtimeSession,
  searchResults,
  searchTerms,
  serviceOf,
  transcriptionHints,
  voicePrompt,
} from "@relay/agent";
import { answerCall, type CallRecording, createGraphClient, terminateCall } from "@relay/channels";
import { messagePreview, newId, type Publisher, publishInboxEvent } from "@relay/core";
import {
  agentOnDuty,
  aiCredits,
  and,
  type createDb,
  eq,
  planOf,
  recordAiUsage,
  schema,
  searchKnowledge,
} from "@relay/db";
import type { Job, Queue } from "bullmq";
import type { CallHelpers } from "../../agent/runtime";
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
  /** The Realtime model for calls (default gpt-realtime-2.1-mini; gpt-realtime-2.1 hears and remembers better, ~3× the cost). */
  VOICE_MODEL?: string;
};

/** What a booking tool returned, as the code reads it for the WhatsApp confirmation. */
type Booked = {
  reference?: string;
  service?: string;
  when?: string;
  time?: string;
  ourTime?: string;
  meetLink?: string;
};

/** The WhatsApp message after the agent booked (or moved) on a call: the details and the meeting link. */
export function bookingConfirmation(b: Booked, moved = false): string {
  return [
    `${b.service ?? "Your booking"} is ${moved ? "moved" : "booked"} ✅`,
    "",
    b.when ? `📅 ${b.when}` : "",
    b.time ? `🕚 ${b.time}${b.ourTime ? ` (${b.ourTime})` : ""}` : "",
    b.meetLink ? `🔗 Google Meet: ${b.meetLink}` : "",
    b.reference ? `Reference: ${b.reference}` : "",
  ]
    .filter((l, i) => l || i === 1)
    .join("\n")
    .trim();
}

/**
 * Runs one of the booking tools for a call. Errors (a time just taken, an unknown service) go back to
 * the model as its output, so it can say so and offer other times.
 */
export async function runCallBookingTool(
  name: string,
  args: Record<string, unknown>,
  o: {
    booking: BookingDeps;
    ctx: RunContext;
    /** Sends the caller a WhatsApp message (the confirmation); its result is reported to the model. */
    sendText: (key: string, text: string) => Promise<{ ok: boolean; reason?: string }>;
  },
): Promise<unknown> {
  const str = (k: string) => (typeof args[k] === "string" ? (args[k] as string).trim() : "");
  const variant = () => {
    const s = serviceOf(o.booking.services, str("service"));
    if (!s) throw new Error("That isn't one of the services that can be booked. Use an id from the list.");
    return s.variantId;
  };
  const confirm = async (key: string, result: unknown, moved: boolean) => {
    const sent = await o.sendText(key, bookingConfirmation(result as Booked, moved)).catch(() => ({
      ok: false,
      reason: "failed",
    }));
    return {
      ...(result as object),
      whatsapp: sent.ok
        ? "The details and meeting link were just sent to their WhatsApp."
        : "The WhatsApp message couldn't be sent: tell them the day and time clearly instead.",
    };
  };
  try {
    switch (name) {
      case callToolNames.findTimes: {
        const part = str("partOfDay");
        return await o.booking.findTimes(
          {
            variantId: variant(),
            ...(str("date") ? { date: str("date") } : {}),
            ...(part === "morning" || part === "afternoon" || part === "evening" ? { partOfDay: part } : {}),
          },
          o.ctx,
        );
      }
      case callToolNames.book: {
        const party = Number(args.partySize);
        const res = await o.booking.book(
          {
            variantId: variant(),
            date: str("date"),
            time: str("time"),
            ...(Number.isInteger(party) && party > 0 ? { partySize: party } : {}),
            ...(str("notes") ? { notes: str("notes").slice(0, 300) } : {}),
          },
          o.ctx,
        );
        const ref = (res as Booked).reference ?? `${str("date")}_${str("time")}`;
        return await confirm(`call_booking:${ref}`, res, false);
      }
      case callToolNames.myBookings:
        return await o.booking.myBookings(o.ctx);
      case callToolNames.move: {
        const res = await o.booking.move(
          { reference: str("reference"), date: str("date"), time: str("time") },
          o.ctx,
        );
        return await confirm(
          `call_booking:${str("reference")}:moved:${str("date")}_${str("time")}`,
          res,
          true,
        );
      }
      case callToolNames.cancel:
        return await o.booking.cancel({ reference: str("reference") }, o.ctx);
      case callToolNames.invite:
        return await o.booking.invite({ reference: str("reference"), email: str("email") }, o.ctx);
      default:
        return { error: `unknown tool ${name}` };
    }
  } catch (err) {
    return { error: (err as Error).message };
  }
}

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
  callHelpers,
}: {
  db: Db;
  redis: Publisher;
  mediaQueue: Queue<MediaJob>;
  env: VoiceAnswerEnv;
  embed: Embedder | null;
  monthlyCredits: number;
  /** The chat agent's booking tools and WhatsApp sending, for the caller's chat (null: none on calls). */
  callHelpers?:
    | ((input: {
        agentId: string;
        organizationId: string;
        branchId: string;
        channelAccountId: string;
        conversationId: string;
        contactId: string;
        callMessageId?: string | null;
      }) => Promise<CallHelpers | null>)
    | null;
}) {
  const realtimeModel = callModelFrom(env);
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
    if (!(await agentOnDuty(db, agent))) return;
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
    // Booking on the call (the same tools as in chat, bound to the caller's chat), and what was said
    // with this customer before the call (the WhatsApp chat, earlier calls' summaries).
    const helpers =
      callHelpers && claimed.contactId
        ? await callHelpers({
            agentId: agent.id,
            organizationId: claimed.organizationId,
            branchId: claimed.branchId,
            channelAccountId: claimed.channelAccountId,
            conversationId: claimed.conversationId,
            contactId: claimed.contactId,
            callMessageId: claimed.messageId,
          }).catch((err) => {
            console.warn(`[calls] booking tools for ${claimed.id}: ${(err as Error).message}`);
            return null;
          })
        : null;
    const booking: CallBooking | null = helpers?.booking?.services.length
      ? { services: helpers.booking.services, timezone: helpers.booking.timezone }
      : null;
    const runCtx: RunContext = {
      orgId: claimed.organizationId,
      branchId: claimed.branchId,
      agentId: agent.id,
      conversationId: claimed.conversationId,
      contactId: claimed.contactId,
      mode: "live",
      timezone,
      now: new Date(),
    };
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
          instructions: voicePrompt(profile, {
            contactName: contact?.name,
            now,
            booking,
            history: helpers
              ? callHistory(helpers.lines, { agentName: agent.name, timezone: helpers.timezone })
              : "",
            facts: helpers?.facts,
          }),
          voice: agent.callVoice,
          model: realtimeModel,
          booking,
          transcription: transcriptionHints({
            languages: agent.languages,
            words: [org.name, agent.name, "WhatsApp", ...(booking?.services.map((s) => s.title) ?? [])],
          }),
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
                ? searchResults(
                    hits.map((h) => ({ source: h.title, text: h.content, byTeam: h.kind === "qa" })),
                  )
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
          if (helpers?.booking && booking)
            return {
              output: await runCallBookingTool(name, args, {
                booking: helpers.booking,
                ctx: { ...runCtx, now: new Date() },
                sendText: helpers.sendText,
              }),
            };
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
