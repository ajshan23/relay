import { randomUUID } from "node:crypto";
import {
  type AgentProfile,
  aiConfigured,
  type BookingDeps,
  builtinTools,
  type ChatLine,
  chatMessages,
  contextNote,
  costMicros,
  createEmbedder,
  createModelCaller,
  defaultMonthlyCredits,
  modelFor,
  type RunContext,
  runTurn,
  searchTerms,
  systemPrompt,
  type TurnOutcome,
} from "@relay/agent";
import { messagePreview, newId } from "@relay/core";
import {
  agentFreeTimes,
  aiCredits,
  and,
  bookableServices,
  bookingSettingsOf,
  calendarDepsFrom,
  catalogAgentDeps,
  catalogShape,
  desc,
  eq,
  inArray,
  recordAiUsage,
  schema,
  searchKnowledge,
  sql,
} from "@relay/db";
import { catalogEmbeddingDimensions } from "@relay/db/schema";
import { reportError } from "@relay/errors";
import type { AppContext } from "../../context";
import type { Conversation } from "./access";

/*
 * "Draft with Mira": the branch's AI agent writes the next reply for a teammate, who edits and sends
 * it. One turn of the real harness with read-only tools (knowledge, catalogue, free booking times):
 * nothing is sent, booked or saved. Costs one AI credit, like a reply.
 */

const HISTORY = 30;

/** Why a draft couldn't be written, in words for the person who asked. */
export type DraftRefusal = { status: 402 | 422 | 502; code: string; message: string };

export type Draft = {
  text: string;
  agentName: string;
  /** Set when the agent would rather a person answered (it still suggests words when it can). */
  note: string | null;
  /** The knowledge it looked at. */
  sources: string[];
};

/** The words of the agent's answer, whatever shape it chose. */
function textOf(o: TurnOutcome): string {
  switch (o.kind) {
    case "reply":
    case "options":
    case "confirm":
      return o.text;
    case "handoff":
    case "close":
    case "items":
    case "media":
      return o.text ?? "";
    default:
      return "";
  }
}

export async function draftReply(
  ctx: AppContext,
  conversation: Conversation,
): Promise<{ ok: true; draft: Draft } | ({ ok: false } & DraftRefusal)> {
  const orgId = conversation.organizationId;
  const branchId = conversation.branchId;
  if (conversation.kind !== "direct" || !branchId)
    return { ok: false, status: 422, code: "not_direct", message: "Drafts are for chats with one customer." };
  if (!aiConfigured(ctx.config))
    return {
      ok: false,
      status: 422,
      code: "ai_not_configured",
      message: "The AI isn't set up on this server yet (no AI key).",
    };

  // The agent answering this chat, else the branch's live one (the one that answers new chats first).
  const A = schema.aiAgent;
  const [agent] = await ctx.db
    .select()
    .from(A)
    .where(and(eq(A.organizationId, orgId), eq(A.branchId, branchId)))
    .orderBy(
      desc(sql`${A.id} = ${conversation.aiAgentId ?? ""}`),
      desc(sql`${A.status} = 'live'`),
      desc(A.answerUnclaimed),
      desc(A.updatedAt),
    )
    .limit(1);
  if (!agent)
    return {
      ok: false,
      status: 422,
      code: "no_agent",
      message: "This branch has no AI agent yet. Create one in AI agent → Teach.",
    };
  if (!agent.instructions.trim() && !agent.role.trim())
    return {
      ok: false,
      status: 422,
      code: "not_ready",
      message: `Teach ${agent.name} about the business first (AI agent → Teach).`,
    };
  const credits = await aiCredits(ctx.db, orgId, defaultMonthlyCredits);
  if (credits.left < 1)
    return {
      ok: false,
      status: 402,
      code: "no_credits",
      message: "This month's AI credits are used up. Add credits or wait for next month.",
    };

  const [[org], [branch], [contact], history] = await Promise.all([
    ctx.db
      .select({ name: schema.organization.name })
      .from(schema.organization)
      .where(eq(schema.organization.id, orgId)),
    ctx.db
      .select({ timezone: schema.branch.timezone })
      .from(schema.branch)
      .where(eq(schema.branch.id, branchId)),
    conversation.contactId
      ? ctx.db
          .select({ name: schema.contact.name, tagIds: schema.contact.tagIds })
          .from(schema.contact)
          .where(eq(schema.contact.id, conversation.contactId))
      : Promise.resolve([null]),
    ctx.db
      .select({
        direction: schema.message.direction,
        senderType: schema.message.senderType,
        type: schema.message.type,
        content: schema.message.content,
        sentAt: schema.message.sentAt,
      })
      .from(schema.message)
      .where(
        and(
          eq(schema.message.conversationId, conversation.id),
          sql`${schema.message.type} not in ('note', 'reaction', 'call')`,
          sql`not (${schema.message.direction} = 'outbound' and ${schema.message.status} = 'failed')`,
        ),
      )
      .orderBy(desc(schema.message.sentAt))
      .limit(HISTORY),
  ]);
  const lines: ChatLine[] = history
    .reverse()
    .map((m) => {
      const c = m.content as Record<string, unknown>;
      const description = typeof c.description === "string" ? c.description : null;
      const preview = messagePreview(m.type, c, m.direction).text;
      const text =
        m.type === "text"
          ? (preview ?? "")
          : `[${m.type}${preview ? `: ${preview}` : ""}${description ? ` (shows: ${description})` : ""}]`;
      const from: ChatLine["from"] =
        m.direction === "inbound" ? "customer" : m.senderType === "user" ? "team" : "agent";
      return { from, text: text.trim(), at: m.sentAt };
    })
    .filter((l) => l.text);
  if (!lines.some((l) => l.from === "customer"))
    return {
      ok: false,
      status: 422,
      code: "nothing_to_answer",
      message: "The customer hasn't written yet, so there's nothing to answer.",
    };
  const tags = contact?.tagIds?.length
    ? (
        await ctx.db
          .select({ name: schema.tag.name })
          .from(schema.tag)
          .where(inArray(schema.tag.id, contact.tagIds))
      ).map((t) => t.name)
    : [];

  // Free booking times are real; booking, moving and cancelling are refused (the teammate does that).
  const bookingSetup = await bookingSettingsOf(ctx.db, orgId, branchId);
  const services = bookingSetup.enabled
    ? await bookableServices(ctx.db, { organizationId: orgId, branchId })
    : [];
  const notInDraft = async (): Promise<never> => {
    throw new Error("Drafts don't change anything: suggest the time and let the team book it.");
  };
  const booking: BookingDeps | undefined = services.length
    ? {
        timezone: bookingSetup.timezone,
        services,
        findTimes: ({ variantId, date, partOfDay }) =>
          agentFreeTimes(ctx.db, {
            calendar: calendarDepsFrom(ctx.config),
            organizationId: orgId,
            branchId,
            variantId,
            timezone: bookingSetup.timezone,
            ...(date ? { date } : {}),
            ...(partOfDay ? { partOfDay } : {}),
            now: new Date(),
          }),
        book: notInDraft,
        move: notInDraft,
        cancel: notInDraft,
        invite: notInDraft,
        myBookings: async () => ({ bookings: [] }),
      }
    : undefined;

  const shape = await catalogShape(ctx.db, orgId, branchId);
  const profile: AgentProfile = {
    name: agent.name,
    role: agent.role,
    businessName: org?.name ?? "the business",
    instructions: agent.instructions,
    tone: agent.tone,
    languages: agent.languages,
    handoffWhen: agent.handoff.when,
    booking: !!booking,
    catalog: !!shape,
  };
  const runCtx: RunContext = {
    orgId,
    branchId,
    agentId: agent.id,
    conversationId: conversation.id,
    contactId: conversation.contactId,
    mode: "test",
    timezone: branch?.timezone || "UTC",
    now: new Date(),
    contact: { phone: "", name: contact?.name ?? "the customer", fields: {} },
  };
  const embed = createEmbedder(ctx.config);
  const embedCatalog = createEmbedder(ctx.config, { dimensions: catalogEmbeddingDimensions });
  const sources = new Set<string>();
  const tools = builtinTools({
    ...(booking ? { booking } : {}),
    editableFields: [],
    ...(shape
      ? {
          catalog: catalogAgentDeps(ctx.db, {
            organizationId: orgId,
            branchId,
            shape,
            embed: async (text) => (await embedCatalog([text])).embeddings[0] ?? null,
            terms: searchTerms,
          }),
        }
      : {}),
    searchKnowledge: async (query) => {
      const embedding = (await embed([query]).catch(() => null))?.embeddings[0] ?? null;
      const hits = await searchKnowledge(ctx.db, { orgId, branchId, terms: searchTerms(query), embedding });
      for (const h of hits) sources.add(h.title);
      return hits.map((h) => ({ source: h.title, text: h.content, byTeam: h.kind === "qa" }));
    },
  });

  const draftId = randomUUID();
  try {
    const result = await runTurn({
      model: modelFor(agent.model, process.env, agent.engine),
      system: `${systemPrompt(profile)}\n\n${draftRule}`,
      messages: chatMessages(
        lines,
        contextNote(runCtx, { name: contact?.name ?? null, tags }, agent.languages),
      ),
      tools,
      ctx: runCtx,
      callModel: createModelCaller(ctx.config, { cacheKey: agent.id }),
      onModelCall: (r, i) =>
        recordAiUsage(ctx.db, {
          id: newId("aiUsage"),
          organizationId: orgId,
          branchId,
          agentId: agent.id,
          stepKey: `draft:${draftId}:model${i}`,
          kind: "try",
          model: r.model,
          inputTokens: r.usage.inputTokens,
          cachedTokens: r.usage.cachedTokens,
          outputTokens: r.usage.outputTokens,
          costMicros: costMicros(r.model, r.usage),
          // One credit per draft, like a reply.
          credits: i === 0 ? 1 : 0,
          latencyMs: r.latencyMs,
        }),
    });
    const o = result.outcome;
    const text = textOf(o).trim();
    const note =
      o.kind === "handoff"
        ? `${agent.name} thinks a person should answer this: ${o.reason}.`
        : o.kind === "reply" && o.gap
          ? `${agent.name} couldn't find this in what it was taught. Check before sending.`
          : null;
    if (!text)
      return {
        ok: false,
        status: 422,
        code: "no_draft",
        message: note ?? `${agent.name} had nothing to suggest for this chat.`,
      };
    return { ok: true, draft: { text, agentName: agent.name, note, sources: [...sources] } };
  } catch (err) {
    reportError(err, { area: "ai agent", orgId: conversation.organizationId, group: "draft a reply" });
    return {
      ok: false,
      status: 502,
      code: "ai_failed",
      message: `The AI didn't answer: ${(err as Error).message.slice(0, 200)}`,
    };
  }
}

/** Added to the agent's instructions: it writes for a teammate, who sends the words as their own. */
const draftRule = [
  "Right now you are not talking to the customer yourself. A person from the team asked you to draft the next reply in this chat; they will read it, change it if needed and send it themselves.",
  "Write only the message to send to the customer, in the same voice and language you would use. Don't hand the chat over or close it: if you can't answer, write a short, honest reply the team member can send (for example that they'll check and come back).",
  "Never claim something was booked, changed or saved: you can't do that here. Suggest the time or step instead.",
].join("\n");
