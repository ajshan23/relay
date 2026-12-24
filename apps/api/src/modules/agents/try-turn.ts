import { randomUUID } from "node:crypto";
import {
  type AgentProfile,
  type BookingDeps,
  bookingToolRef,
  builtinTools,
  type ChatLine,
  chatMessages,
  contextNote,
  costMicros,
  createEmbedder,
  createModelCaller,
  creditsFor,
  type FollowUpInput,
  modelFor,
  type RunContext,
  runTurn,
  searchTerms,
  serviceOf,
  systemPrompt,
} from "@relay/agent";
import { newId } from "@relay/core";
import { bookingTimeLabel, zonedTime } from "@relay/core/bookings";
import { taskDueDate, taskDueLabel } from "@relay/core/google-tasks";
import {
  agentFreeTimes,
  and,
  bookableServices,
  bookingSettingsOf,
  calendarDepsFrom,
  catalogAgentDeps,
  catalogCards,
  catalogShape,
  eq,
  inArray,
  recordAiUsage,
  schema,
  searchKnowledge,
  taskConnectionOf,
} from "@relay/db";
import { catalogEmbeddingDimensions } from "@relay/db/schema";
import type { AppContext } from "../../context";
import { testContact, tryTools } from "./tools";

/*
 * One turn of the real harness on a pretend chat: the reply plus what the agent looked at. Used by Try
 * and by the links people open on their phones. Nothing reaches a customer and nothing is changed.
 */

type Agent = typeof schema.aiAgent.$inferSelect;
export type Asked = { messages: { from: "customer" | "agent"; text: string }[]; contactName?: string };

const noTools: Awaited<ReturnType<typeof tryTools>> = { tools: [], wouldSend: async () => null };

/** What a booking question in Try would do on Yes, in words. */
function bookingWouldDo(
  outcome: { toolName: string; input: unknown },
  services: { variantId: string; itemId: string; title: string }[],
  timezone: string,
) {
  const i = (outcome.input ?? {}) as { service?: string; date?: string; time?: string; reference?: string };
  const service = i.service ? serviceOf(services as never, i.service)?.title : undefined;
  const when =
    i.date && i.time
      ? bookingTimeLabel(
          zonedTime(i.date, Number(i.time.slice(0, 2)) * 60 + Number(i.time.slice(3, 5)), timezone),
          timezone,
        )
      : "";
  const text =
    outcome.toolName === "cancel_booking"
      ? `cancel booking ${i.reference ?? ""}`
      : outcome.toolName === "move_booking"
        ? `move booking ${i.reference ?? ""} to ${when}`
        : `book ${service ?? "the service"} for ${when}`;
  return { kind: "booking" as const, text: text.trim() };
}

/** `stranger`: whoever has the link, not someone from the business. */
export async function tryTurn(ctx: AppContext, agent: Agent, asked: Asked, stranger = false) {
  const orgId = agent.organizationId;
  const [org] = await ctx.db
    .select({ name: schema.organization.name })
    .from(schema.organization)
    .where(eq(schema.organization.id, orgId));
  const [branch] = await ctx.db
    .select({ timezone: schema.branch.timezone })
    .from(schema.branch)
    .where(eq(schema.branch.id, agent.branchId));
  const fields = agent.editableFields.length
    ? await ctx.db
        .select({ key: schema.contactField.key, label: schema.contactField.label })
        .from(schema.contactField)
        .where(
          and(
            eq(schema.contactField.organizationId, orgId),
            inArray(schema.contactField.key, agent.editableFields),
          ),
        )
    : [];
  // Someone with a link is a stranger: the business's own systems are never called for them.
  const own = stranger ? noTools : await tryTools(ctx, agent.id);
  // Follow-ups in Try: never added to Google Tasks; the result says what would be.
  const taskConn = stranger ? null : await taskConnectionOf(ctx.db, orgId, agent.branchId);
  const followUps = !!(taskConn?.listId && taskConn.status === "active" && taskConn.enabled);
  // Booking in Try: free times are real; booking, moving and cancelling are never carried out.
  const bookingSetup = await bookingSettingsOf(ctx.db, orgId, agent.branchId);
  const services = bookingSetup.enabled
    ? await bookableServices(ctx.db, { organizationId: orgId, branchId: agent.branchId })
    : [];
  const notInTry = async (): Promise<never> => {
    throw new Error("Changes aren't made in Try.");
  };
  const booking: BookingDeps | undefined = services.length
    ? {
        timezone: bookingSetup.timezone,
        services,
        findTimes: ({ variantId, date, partOfDay }) =>
          agentFreeTimes(ctx.db, {
            calendar: calendarDepsFrom(ctx.config),
            organizationId: orgId,
            branchId: agent.branchId,
            variantId,
            timezone: bookingSetup.timezone,
            ...(date ? { date } : {}),
            ...(partOfDay ? { partOfDay } : {}),
            now: new Date(),
          }),
        book: notInTry,
        move: notInTry,
        cancel: notInTry,
        invite: notInTry,
        myBookings: async () => ({ bookings: [] }),
      }
    : undefined;
  const profile: AgentProfile = {
    ownTools: own.tools.length > 0,
    booking: !!booking,
    name: agent.name,
    role: agent.role,
    businessName: org?.name ?? "the business",
    instructions: agent.instructions,
    tone: agent.tone,
    languages: agent.languages,
    handoffWhen: agent.handoff.when,
    followUps,
  };
  const shape = await catalogShape(ctx.db, orgId, agent.branchId);
  profile.catalog = !!shape;
  const runCtx: RunContext = {
    orgId,
    branchId: agent.branchId,
    agentId: agent.id,
    conversationId: null,
    contactId: null,
    mode: "test",
    timezone: branch?.timezone || "UTC",
    now: new Date(),
    contact: { ...testContact, name: asked.contactName ?? testContact.name },
  };
  const embed = createEmbedder(ctx.config);
  const embedCatalog = createEmbedder(ctx.config, { dimensions: catalogEmbeddingDimensions });
  const found: { source: string; text: string }[] = [];
  const tools = [
    ...builtinTools({
      ...(booking ? { booking } : {}),
      ...(followUps
        ? {
            tasks: {
              add: async (input: FollowUpInput) => {
                const due = taskDueDate(input.due, runCtx.now, branch?.timezone || "UTC");
                return {
                  added: false,
                  test: true,
                  wouldAdd: {
                    title: input.title,
                    due: due ? taskDueLabel(due) : null,
                    list: taskConn?.listName,
                  },
                  note: "This is a test chat, so nothing was added to Google Tasks. Reply as if it was.",
                };
              },
            },
          }
        : {}),
      editableFields: fields,
      ...(shape
        ? {
            catalog: catalogAgentDeps(ctx.db, {
              organizationId: orgId,
              branchId: agent.branchId,
              shape,
              embed: async (text) => (await embedCatalog([text])).embeddings[0] ?? null,
              terms: searchTerms,
            }),
          }
        : {}),
      searchKnowledge: async (query) => {
        const embedding = (await embed([query]).catch(() => null))?.embeddings[0] ?? null;
        const hits = await searchKnowledge(ctx.db, {
          orgId,
          branchId: agent.branchId,
          terms: searchTerms(query),
          embedding,
        });
        const out = hits.map((h) => ({ source: h.title, text: h.content, byTeam: h.kind === "qa" }));
        found.push(...out);
        return out;
      },
      // A test never changes a real contact: say what would be saved.
      updateContact: async (change) =>
        ({
          saved: [...Object.keys(change.fields), ...change.addTags.map((t) => `tag:${t}`)],
          test: true,
        }) as never,
    }),
    ...own.tools,
  ];
  const lines: ChatLine[] = asked.messages.map((m) => ({ from: m.from, text: m.text }));
  const tryId = randomUUID();
  const result = await runTurn({
    model: modelFor(agent.model, process.env, agent.engine),
    system: systemPrompt(profile),
    messages: chatMessages(
      lines,
      contextNote(runCtx, { name: asked.contactName ?? "Test customer" }, agent.languages),
    ),
    tools,
    ctx: runCtx,
    callModel: createModelCaller(ctx.config, { cacheKey: agent.id }),
    onModelCall: (r, i) =>
      recordAiUsage(ctx.db, {
        id: newId("aiUsage"),
        organizationId: orgId,
        branchId: agent.branchId,
        agentId: agent.id,
        stepKey: `try:${tryId}:model${i}`,
        kind: "try",
        model: r.model,
        inputTokens: r.usage.inputTokens,
        cachedTokens: r.usage.cachedTokens,
        outputTokens: r.usage.outputTokens,
        costMicros: costMicros(r.model, r.usage),
        credits: creditsFor("try", i),
        latencyMs: r.latencyMs,
      }),
  });
  // Items Mira chose to show, as the cards the customer would get.
  const shownIds =
    result.outcome.kind === "items"
      ? result.outcome.itemIds
      : result.outcome.kind === "media"
        ? [result.outcome.itemId]
        : [];
  const cards = shownIds.length
    ? await catalogCards(ctx.db, { organizationId: orgId, branchId: agent.branchId, ids: shownIds })
    : [];
  return {
    outcome: result.outcome,
    wouldSend:
      result.outcome.kind === "confirm" && result.outcome.toolId === bookingToolRef.toolId
        ? bookingWouldDo(result.outcome, services, bookingSetup.timezone)
        : await own.wouldSend(result.outcome, runCtx),
    cards,
    tools: result.trace.tools.map((t) => ({ name: t.name, input: t.input, ok: t.result.ok })),
    knowledge: found,
    usage: result.trace.calls.map((call) => ({
      model: call.model,
      ...call.usage,
      costMicros: costMicros(call.model, call.usage),
      latencyMs: call.latencyMs,
    })),
  };
}
