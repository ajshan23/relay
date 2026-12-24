import { randomUUID } from "node:crypto";
import {
  builtinTools,
  chatMessages,
  contextNote,
  costMicros,
  type Embedder,
  type ModelCaller,
  modelFor,
  runTurn,
  searchTerms,
  systemPrompt,
} from "@relay/agent";
import { newId } from "@relay/core";
import { type createDb, eq, recordAiUsage, schema, searchKnowledge } from "@relay/db";

/*
 * Asks a new agent a question the way a customer would and says how it did. Used before a question is
 * suggested to the business: one she answers well is a good first thing to tap, and one she really
 * can't answer is worth teaching her. Same prompt and knowledge as a live chat; nothing is sent.
 */

type Db = ReturnType<typeof createDb>["db"];
export type Answered = { answered: boolean; text: string };
export type QuestionAsker = (agentId: string, question: string) => Promise<Answered>;

export function createQuestionAsker(deps: {
  db: Db;
  callModel: ModelCaller;
  embed: Embedder | null;
}): QuestionAsker {
  const { db } = deps;
  return async (agentId, question) => {
    const [row] = await db
      .select({
        agent: schema.aiAgent,
        business: schema.organization.name,
        timezone: schema.branch.timezone,
      })
      .from(schema.aiAgent)
      .innerJoin(schema.organization, eq(schema.organization.id, schema.aiAgent.organizationId))
      .innerJoin(schema.branch, eq(schema.branch.id, schema.aiAgent.branchId))
      .where(eq(schema.aiAgent.id, agentId))
      .limit(1);
    if (!row) return { answered: false, text: "" };
    const { agent } = row;
    const ctx = {
      orgId: agent.organizationId,
      branchId: agent.branchId,
      agentId,
      conversationId: null,
      contactId: null,
      mode: "test" as const,
      timezone: row.timezone || "UTC",
      now: new Date(),
    };
    const { outcome } = await runTurn({
      model: modelFor(agent.model, process.env, agent.engine),
      system: systemPrompt({
        name: agent.name,
        role: agent.role,
        businessName: row.business,
        instructions: agent.instructions,
        tone: agent.tone,
        languages: agent.languages,
        handoffWhen: agent.handoff.when,
      }),
      messages: chatMessages([{ from: "customer", text: question }], contextNote(ctx, {}, agent.languages)),
      tools: builtinTools({
        editableFields: [],
        searchKnowledge: async (query) => {
          const embedding = deps.embed
            ? ((await deps.embed([query]).catch(() => null))?.embeddings[0] ?? null)
            : null;
          const hits = await searchKnowledge(db, {
            orgId: agent.organizationId,
            branchId: agent.branchId,
            terms: searchTerms(query),
            embedding,
          });
          return hits.map((h) => ({ source: h.title, text: h.content, byTeam: h.kind === "qa" }));
        },
        updateContact: async () => ({ saved: [] }) as never,
      }),
      ctx,
      callModel: deps.callModel,
      onModelCall: (r) =>
        recordAiUsage(db, {
          id: newId("aiUsage"),
          organizationId: agent.organizationId,
          branchId: agent.branchId,
          agentId,
          stepKey: `check:${randomUUID()}`,
          kind: "learn",
          model: r.model,
          inputTokens: r.usage.inputTokens,
          cachedTokens: r.usage.cachedTokens,
          outputTokens: r.usage.outputTokens,
          costMicros: costMicros(r.model, r.usage),
          latencyMs: r.latencyMs,
        }),
    });
    const text = "text" in outcome ? (outcome.text ?? "") : "";
    return { answered: outcome.kind === "reply" && !outcome.gap, text };
  };
}
