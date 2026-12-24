import { aiConfigured } from "@relay/agent";
import { newTestCode, testCodeHours, testMessage, whatsappLink } from "@relay/core/agent-test";
import { and, desc, eq, inArray, ne, reachedStep, schema, sql } from "@relay/db";
import type { Context, Hono } from "hono";
import type { AppContext } from "../../context";
import { fail } from "../branches/access";
import type { BranchEnv } from "../contacts/shared";

/*
 * Testing the agent on the real WhatsApp number while customers still get nothing from it:
 *   GET    /api/agents/:id/testing                 the numbers with a ready link each, and who is testing
 *   POST   /api/agents/:id/testing                 starts it (or gives a new code when the last ran out)
 *   DELETE /api/agents/:id/testing                 back to "not live yet"
 *   DELETE /api/agents/:id/testing/testers/:contact  she stops answering that person
 * Sending the message in the link makes someone a tester (the worker, agent/runtime.ts). For people who
 * may change the agent.
 */

const A = schema.aiAgent;
type AgentRow = typeof A.$inferSelect;

/** An agent as the app gets it. The test code is a way in, so only the testing routes give it out. */
export function publicAgent({ testCode: _code, testCodeExpiresAt: _until, ...agent }: AgentRow) {
  return agent;
}

export function registerTestingRoutes(
  app: Hono<BranchEnv>,
  ctx: AppContext,
  deps: {
    canManage: (c: Context<BranchEnv>) => Promise<boolean>;
    agentIn: (c: Context<BranchEnv>, id: string) => unknown;
  },
) {
  async function agentFor(c: Context<BranchEnv>): Promise<AgentRow | Response> {
    if (!(await deps.canManage(c))) return fail(c, 403, "forbidden");
    const [agent] = await ctx.db
      .select()
      .from(A)
      .where(deps.agentIn(c, c.req.param("id") ?? "") as never);
    return agent ?? fail(c, 404, "not_found");
  }

  const numbersOf = (agent: AgentRow) =>
    ctx.db
      .select({
        id: schema.channelAccount.id,
        name: schema.channelAccount.displayName,
        phone: schema.channelAccount.displayPhone,
        meta: schema.channelAccount.providerMeta,
      })
      .from(schema.channelAccount)
      .where(
        and(
          eq(schema.channelAccount.organizationId, agent.organizationId),
          eq(schema.channelAccount.branchId, agent.branchId),
          eq(schema.channelAccount.type, "whatsapp"),
          eq(schema.channelAccount.status, "active"),
        ),
      )
      .orderBy(schema.channelAccount.createdAt);

  async function view(agent: AgentRow) {
    const testing = agent.status === "testing";
    const code =
      testing && agent.testCodeExpiresAt && agent.testCodeExpiresAt > new Date() ? agent.testCode : null;
    const t = schema.agentTester;
    const m = schema.message;
    const [numbers, testers] = await Promise.all([
      numbersOf(agent),
      ctx.db
        .select({
          contactId: t.contactId,
          conversationId: t.conversationId,
          name: schema.contact.name,
          since: t.createdAt,
          /** How many answers she has given them since. */
          answers: sql<number>`(select count(*)::int from ${m} where ${m.conversationId} = ${t.conversationId}
            and ${m.direction} = 'outbound' and ${m.content} ->> 'aiAgentId' = ${agent.id}
            and ${m.type} <> 'note' and ${m.createdAt} >= ${t.createdAt})`,
        })
        .from(t)
        .innerJoin(schema.contact, eq(schema.contact.id, t.contactId))
        .where(eq(t.agentId, agent.id))
        .orderBy(desc(t.createdAt))
        .limit(20),
    ]);
    // An automation that starts on any message answers before she does.
    const ids = numbers.map((n) => n.id);
    const first = ids.length
      ? await ctx.db
          .select({ id: schema.automation.id, name: schema.automation.name })
          .from(schema.automation)
          .where(
            and(
              inArray(schema.automation.channelAccountId, ids),
              eq(schema.automation.status, "live"),
              eq(schema.automation.triggerType, "message_received"),
            ),
          )
          .limit(3)
      : [];
    return {
      status: agent.status,
      code,
      expiresAt: code ? agent.testCodeExpiresAt : null,
      numbers: numbers.map(({ id, name, phone, meta }) => ({
        id,
        name,
        phone,
        /** The number is also in use on a phone, which can't write to itself. */
        onPhone: !!(meta as { onboarding?: { coexistence?: boolean } } | null)?.onboarding?.coexistence,
        link: code && phone ? whatsappLink(phone, testMessage(agent.name, code)) : null,
      })),
      testers,
      automations: first,
    };
  }

  app.get("/:id/testing", async (c) => {
    const agent = await agentFor(c);
    return agent instanceof Response ? agent : c.json(await view(agent));
  });

  app.post("/:id/testing", async (c) => {
    const agent = await agentFor(c);
    if (agent instanceof Response) return agent;
    if (agent.status === "live")
      return fail(
        c,
        409,
        "already_live",
        `${agent.name} is live and answers customers. Pause first to test.`,
      );
    if (!agent.instructions.trim() && !agent.role.trim())
      return fail(c, 422, "not_ready", "Tell the agent what its job is (Teach) before testing it.");
    if (!aiConfigured(ctx.config))
      return fail(c, 422, "ai_not_configured", "The AI isn't set up on this server yet (no AI key).");
    if (!(await numbersOf(agent)).length)
      return fail(c, 422, "no_number", "Connect a WhatsApp number to this branch first.");
    const good =
      agent.status === "testing" && agent.testCodeExpiresAt && agent.testCodeExpiresAt > new Date();
    if (good) return c.json(await view(agent));
    const [row] = await ctx.db
      .update(A)
      .set({
        status: "testing",
        testCode: newTestCode(),
        testCodeExpiresAt: new Date(Date.now() + testCodeHours * 3_600_000),
        updatedAt: new Date(),
      })
      // Someone may have put it live a moment ago: that wins.
      .where(and(eq(A.id, agent.id), ne(A.status, "live")))
      .returning();
    if (!row) return fail(c, 409, "already_live", `${agent.name} is live now.`);
    await reachedStep(ctx.db, row.organizationId, "tested");
    return c.json(await view(row), 201);
  });

  app.delete("/:id/testing", async (c) => {
    const agent = await agentFor(c);
    if (agent instanceof Response) return agent;
    await ctx.db
      .update(A)
      .set({ status: "draft", testCode: null, testCodeExpiresAt: null, updatedAt: new Date() })
      .where(and(eq(A.id, agent.id), eq(A.status, "testing")));
    return c.json({ ok: true });
  });

  app.delete("/:id/testing/testers/:contact", async (c) => {
    const agent = await agentFor(c);
    if (agent instanceof Response) return agent;
    await ctx.db
      .delete(schema.agentTester)
      .where(
        and(
          eq(schema.agentTester.agentId, agent.id),
          eq(schema.agentTester.contactId, c.req.param("contact")),
        ),
      );
    return c.json(await view(agent));
  });
}
