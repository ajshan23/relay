import { decryptSecretJson, encryptSecret, newId } from "@relay/core";
import { answerPaths } from "@relay/core/agent-tools";
import {
  type AutomationDefinition,
  apiCallLimits,
  apiCallTexts,
  apiCallValue,
  apiOrigin,
  buildApiRequest,
  type CallApiConfig,
  callApiSchema,
  jsonBodyProblem,
  type VariableScope,
  variablesUsed,
} from "@relay/core/automations";
import { HttpCallError, sendHttpCall } from "@relay/core/http-call";
import { assertPublicUrl } from "@relay/core/net";
import { and, asc, eq, ne, schema, sql } from "@relay/db";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import { useUp } from "../../lib/limit";
import { can, fail } from "../branches/access";
import { parseBody } from "../branches/routes";
import type { BranchEnv } from "../contacts/shared";

/*
 * What "Call an API" steps need besides the automation: saved keys, and the Test button.
 *   GET    /api/automations/keys        the branch's keys (never the keys themselves)
 *   POST   /api/automations/keys        save one for a website
 *   PATCH  /api/automations/keys/:id    rename it, or put a new key in its place
 *   DELETE /api/automations/keys/:id    unless an automation uses it
 *   POST   /api/automations/test-call   really calls the API with sample values
 * For people who edit automations. A key can't be read back, and only goes to the website it's for.
 */

const K = schema.savedApiKey;
const name = z.string().trim().min(1, "Give the key a name").max(60);
const header = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/, "A header name has letters, digits and dashes");
const value = z
  .string()
  .trim()
  .min(1, "Paste the key")
  .max(4000)
  .regex(/^[\x20-\x7e]+$/, "The key has characters that can't be sent");
const keyBody = z.object({ name, url: z.string().trim().max(4000), header, value });
const keyPatch = z.object({ name: name.optional(), header: header.optional(), value: value.optional() });
const testBody = z.object({
  config: z.unknown(),
  /** Sample values by path: { "answers.order": "1001" }. */
  values: z.record(z.string().max(200), z.string().max(4000)).default({}),
});

export const publicKey = {
  id: K.id,
  name: K.name,
  origin: K.origin,
  header: K.header,
  hint: K.hint,
};

/** The branch's saved keys, as the editor and the checks see them. */
export const savedKeys = (ctx: AppContext, orgId: string, branchId: string) =>
  ctx.db
    .select(publicKey)
    .from(K)
    .where(and(eq(K.organizationId, orgId), eq(K.branchId, branchId)))
    .orderBy(asc(K.name));

export function registerConnectRoutes(app: Hono<BranchEnv>, ctx: AppContext) {
  const net = { allowPrivate: ctx.config.AGENT_TOOLS_ALLOW_PRIVATE === "1" };
  const secretKey = ctx.config.CHANNEL_SECRET_KEY ?? "";
  const mayEdit = (c: Context<BranchEnv>) =>
    can(c.var.access, "automations.manage", { branchId: c.var.branchId });
  const mine = (c: Context<BranchEnv>, id: string) =>
    and(eq(K.id, id), eq(K.organizationId, c.var.access.orgId), eq(K.branchId, c.var.branchId));
  const noKeys = (c: Context<BranchEnv>) =>
    fail(c, 503, "not_set_up", "Keys can't be saved on this server yet (CHANNEL_SECRET_KEY is missing).");

  app.get("/keys", async (c) => {
    if (!mayEdit(c)) return fail(c, 403, "forbidden");
    return c.json({ keys: await savedKeys(ctx, c.var.access.orgId, c.var.branchId) });
  });

  app.post("/keys", async (c) => {
    if (!mayEdit(c)) return fail(c, 403, "forbidden");
    if (!secretKey) return noKeys(c);
    const parsed = await parseBody(c, keyBody);
    if ("error" in parsed) return parsed.error;
    const b = parsed.data;
    const origin = apiOrigin(b.url);
    if (!origin)
      return fail(c, 422, "no_address", "Fill in the address first: a key belongs to one website.");
    if (!net.allowPrivate && !origin.startsWith("https://"))
      return fail(c, 422, "not_private", "A key is only sent to addresses that start with https://.");
    try {
      await assertPublicUrl(origin, net);
    } catch (err) {
      return fail(c, 422, "bad_address", (err as Error).message);
    }
    const [n] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(K)
      .where(and(eq(K.organizationId, c.var.access.orgId), eq(K.branchId, c.var.branchId)));
    if ((n?.n ?? 0) >= apiCallLimits.keys)
      return fail(
        c,
        422,
        "too_many",
        `A branch can have ${apiCallLimits.keys} saved keys. Delete one first.`,
      );
    const [row] = await ctx.db
      .insert(K)
      .values({
        id: newId("savedApiKey"),
        organizationId: c.var.access.orgId,
        branchId: c.var.branchId,
        name: b.name,
        origin,
        header: b.header,
        secret: encryptSecret({ value: b.value }, secretKey),
        hint: b.value.slice(-4),
        createdByUserId: c.var.access.userId,
      })
      .returning(publicKey);
    return c.json({ key: row }, 201);
  });

  app.patch("/keys/:keyId", async (c) => {
    if (!mayEdit(c)) return fail(c, 403, "forbidden");
    if (!secretKey) return noKeys(c);
    const parsed = await parseBody(c, keyPatch);
    if ("error" in parsed) return parsed.error;
    const b = parsed.data;
    const [row] = await ctx.db
      .update(K)
      .set({
        ...(b.name ? { name: b.name } : {}),
        ...(b.header ? { header: b.header } : {}),
        ...(b.value ? { secret: encryptSecret({ value: b.value }, secretKey), hint: b.value.slice(-4) } : {}),
        updatedAt: new Date(),
      })
      .where(mine(c, c.req.param("keyId")))
      .returning(publicKey);
    if (!row) return fail(c, 404, "not_found");
    return c.json({ key: row });
  });

  app.delete("/keys/:keyId", async (c) => {
    if (!mayEdit(c)) return fail(c, 403, "forbidden");
    const id = c.req.param("keyId");
    const a = schema.automation;
    const v = schema.automationVersion;
    const uses = (def: unknown) =>
      (def as AutomationDefinition | null)?.nodes?.some(
        (n) => n.type === "call_api" && n.config.keyId === id,
      );
    const rows = await ctx.db
      .select({ name: a.name, draft: a.draft, live: v.definition })
      .from(a)
      .leftJoin(v, eq(v.id, a.liveVersionId))
      .where(
        and(
          eq(a.organizationId, c.var.access.orgId),
          eq(a.branchId, c.var.branchId),
          ne(a.status, "archived"),
        ),
      );
    const used = rows.filter((r) => uses(r.draft) || uses(r.live)).map((r) => `“${r.name}”`);
    if (used.length)
      return fail(
        c,
        409,
        "in_use",
        `${used.slice(0, 3).join(", ")}${used.length > 3 ? ` and ${used.length - 3} more` : ""} ${used.length === 1 ? "uses" : "use"} this key. Take it out there first.`,
      );
    const [row] = await ctx.db.delete(K).where(mine(c, id)).returning({ id: K.id });
    if (!row) return fail(c, 404, "not_found");
    return c.body(null, 204);
  });

  app.post("/test-call", async (c) => {
    if (!mayEdit(c)) return fail(c, 403, "forbidden");
    const parsed = await parseBody(c, testBody);
    if ("error" in parsed) return parsed.error;
    const checked = callApiSchema.safeParse(parsed.data.config);
    if (!checked.success)
      return fail(c, 422, "incomplete", checked.error.issues[0]?.message ?? "Finish the step first.");
    const config: CallApiConfig = checked.data;
    if (config.method !== "GET" && config.bodyType === "json") {
      const problem = jsonBodyProblem(config.body);
      if (problem) return fail(c, 422, "bad_body", problem);
    }
    const full = await useUp(ctx, [
      { key: `test-call:${c.var.access.orgId}`, max: apiCallLimits.testsPerMinute, seconds: 60 },
    ]);
    if (full === "full") return fail(c, 429, "too_many", "That's a lot of tests. Try again in a minute.");

    let key: { header: string; value: string } | null = null;
    if (config.keyId) {
      const [row] = await ctx.db.select().from(K).where(mine(c, config.keyId)).limit(1);
      if (!row) return fail(c, 422, "key_gone", "The saved key was deleted. Pick another one.");
      if (row.origin !== apiOrigin(config.url))
        return fail(
          c,
          422,
          "key_elsewhere",
          `“${row.name}” is a key for ${row.origin}, not for this address.`,
        );
      key = { header: row.header, value: decryptSecretJson<{ value: string }>(row.secret, secretKey).value };
    }

    let request: ReturnType<typeof buildApiRequest>;
    try {
      request = buildApiRequest(config, sampleScope(config, parsed.data.values));
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message, status: null, ms: null, request: null });
    }
    const shown = { method: request.method, url: request.url, body: request.body ?? null };
    try {
      const res = await sendHttpCall(request, key, net);
      return c.json({
        ok: true,
        status: res.status,
        ms: res.ms,
        answer: res.data,
        paths: answerPaths(res.data),
        saved: apiCallValue(config, { status: res.status, data: res.data }),
        request: shown,
      });
    } catch (err) {
      if (!(err instanceof HttpCallError)) throw err;
      return c.json({ ok: false, error: err.message, status: err.httpStatus, ms: err.ms, request: shown });
    }
  });
}

/** The values a test uses: what was typed for each {{value}} in the step, and nothing of a real customer. */
function sampleScope(config: CallApiConfig, values: Record<string, string>): VariableScope {
  const scope: VariableScope = {
    contact: {},
    trigger: {},
    answers: {},
    values: {},
    chat: {},
    business: {},
    meeting: {},
  };
  for (const path of variablesUsed(apiCallTexts(config).join("\n"))) {
    const keys = path.split(".");
    if (keys.some((k) => k === "__proto__" || k === "constructor" || k === "prototype")) continue;
    let at = scope as unknown as Record<string, unknown>;
    for (const k of keys.slice(0, -1)) {
      const next = at[k];
      // {{answers.pickup}} and {{answers.pickup.address}} in one step: the first becomes its text.
      at[k] = typeof next === "object" && next ? next : next === undefined ? {} : { text: next };
      at = at[k] as Record<string, unknown>;
    }
    const last = keys.at(-1) as string;
    const old = at[last];
    if (old && typeof old === "object") (old as Record<string, unknown>).text = values[path] ?? "";
    else at[last] = values[path] ?? "";
  }
  return scope;
}
