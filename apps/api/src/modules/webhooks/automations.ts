import { createHash, timingSafeEqual } from "node:crypto";
import { decryptSecretJson, newId } from "@relay/core";
import {
  type AutomationRunInput,
  answerParts,
  automationEvents,
  automationWorkflows,
  migrateDefinition,
  readAnswerPart,
  type WaitWebhookConfig,
  type WebhookAnsweredPayload,
  type WebhookResult,
  waitWebhookSchema,
  webhookLimits,
} from "@relay/core/automations";
import { isWebhookTrigger, readFormFields, readWebhookBody, webhookPerson } from "@relay/core/webhook";
import { answerScope, matchScope, readAnswerLink } from "@relay/core/webhook-answer";
import { and, type createDb, eq, schema, sql, sqlExecutor } from "@relay/db";
import type { Context } from "hono";
import { Hono } from "hono";
import type { AppContext } from "../../context";
import { useUp } from "../../lib/limit";

/*
 * An automation's own link: another system (a website form, a shop, a CRM) sends data here and the
 * automation starts for the person in it. The secret in the address is what allows it, plus a header of
 * the business's choice when they set one. This only checks, stores and answers; the worker's router
 * finds the person and applies the run rules (routeWebhook). Storing the request and queueing the work
 * are one transaction, so a 202 is never lost. Mounted at /webhooks/in, outside /api: no session, and
 * other systems call it directly. Anything it stores shows in the automation's Requests tab.
 *
 * Answers for "Wait for a webhook" steps come in two ways, and wake the run that waits (or are kept for
 * when it gets there):
 *   /webhooks/answer/<token>       a customer's own link: the token is signed and names the run and step
 *   /webhooks/in/<secret>/<name>   one address for everybody: a value in the data says who it's for
 */

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

/** The sender's own id of an event, the same when they send it again. */
const eventIdHeaders = [
  "idempotency-key",
  "webhook-id",
  "svix-id",
  "x-shopify-webhook-id",
  "x-event-id",
  "x-github-delivery",
];

const R = schema.webhookRequest;
type Tx = Parameters<Parameters<ReturnType<typeof createDb>["db"]["transaction"]>[0]>[0];
type Owner = { automationId: string; organizationId: string };
type Read = { data: unknown; raw: string };
/** Someone who may be waiting: where the answer is announced, and what they keep of it. */
type Waiting = { scope: string; parts: WebhookAnsweredPayload["parts"] };

/** What both kinds of links do with a request: count it, read it, store it once, and pass it on. */
function receiver(ctx: AppContext) {
  /** An answer when there were too many this minute, else null. */
  async function tooMany(c: Context, automationId: string) {
    const full = await useUp(ctx, [
      { key: `webhook-in:${automationId}`, max: webhookLimits.perMinute, seconds: 60 },
    ]);
    if (full !== "full") return null;
    c.header("retry-after", "60");
    return c.json(
      {
        error: "too_many",
        message: `At most ${webhookLimits.perMinute} requests a minute. Try again later.`,
      },
      429,
    );
  }

  /** Stores it without starting or waking anything. */
  async function note(of: Owner, result: WebhookResult, o: Partial<typeof R.$inferInsert> = {}) {
    const id = newId("webhookRequest");
    await ctx.db.insert(R).values({
      id,
      organizationId: of.organizationId,
      automationId: of.automationId,
      result,
      data: null,
      ...o,
    });
    if (o.data != null) await forgetOldData(of.automationId);
    return id;
  }

  /** The data, or the answer to give when it can't be taken. */
  async function read(c: Context, of: Owner, o: { waitName?: string; emptyIsFine?: boolean } = {}) {
    const got = await readData(c);
    if (got === "too_big") {
      await note(of, "too_big", { waitName: o.waitName });
      return c.json(
        { error: "too_big", message: `Send at most ${webhookLimits.bytes / 1024} KB at a time.` },
        413,
      );
    }
    if (got === "empty" && o.emptyIsFine) return { data: {}, raw: "" };
    if (!got || got === "empty") {
      await note(of, "unreadable", { waitName: o.waitName });
      return c.json({ error: "unreadable", message: "Send JSON or form fields." }, 400);
    }
    return got;
  }

  /**
   * Stores a request and does its work in one transaction, so a 202 is never lost, and once for the same
   * event sent twice: by the sender's own id of it, else the same data within a minute. `within` keeps
   * apart what only looks the same, like "paid" for two customers.
   */
  async function once(
    c: Context,
    of: Owner,
    got: Read,
    o: { within?: string; waitName?: string },
    work: (tx: Tx, id: string) => Promise<{ result: WebhookResult; runId?: string }>,
  ) {
    const eventId = eventIdHeaders.map((h) => c.req.header(h)?.trim()).find(Boolean);
    const eventKey = `${o.within ? `${o.within}:` : ""}${
      eventId ? `id:${eventId.slice(0, 200)}` : `data:${createHash("sha256").update(got.raw).digest("hex")}`
    }`;
    const id = newId("webhookRequest");
    const repeat = await ctx.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`webhook-in:${of.automationId}:${eventKey}`}))`,
      );
      const [before] = await tx
        .select({ id: R.id })
        .from(R)
        .where(
          and(
            eq(R.automationId, of.automationId),
            eq(R.eventKey, eventKey),
            eventId
              ? undefined
              : sql`${R.receivedAt} > now() - ${webhookLimits.sameDataSeconds}::int * interval '1 second'`,
          ),
        )
        .limit(1);
      const done = before ? { result: "repeat" as const } : await work(tx, id);
      await tx.insert(R).values({
        id,
        organizationId: of.organizationId,
        automationId: of.automationId,
        waitName: o.waitName,
        data: got.data,
        // A repeat keeps no key, so the first one stays the one to compare with.
        eventKey: before ? null : eventKey,
        ...done,
      });
      return !!before;
    });
    await forgetOldData(of.automationId);
    return c.json({ received: true, id, ...(repeat ? { repeat: true } : {}) }, 202);
  }

  /** Announces an answer to whoever waits for it now; kept for a run that gets there later. */
  function answer(c: Context, of: Owner, name: string, got: Read, waiting: Waiting[], within: string) {
    return once(c, of, got, { within, waitName: name }, async (tx, id) => {
      const woken: string[] = [];
      // Always in the same order, so two answers never wait for each other's lock.
      for (const w of [...waiting].sort((a, b) => a.scope.localeCompare(b.scope))) {
        const payload: WebhookAnsweredPayload = {
          requestId: id,
          at: new Date().toISOString(),
          parts: w.parts,
        };
        const { matchedRuns } = await ctx.kairos.publish(
          {
            tenantId: of.organizationId,
            key: automationEvents.webhookAnswered,
            scope: w.scope,
            payload,
            dedupeKey: `webhook:${id}:${w.scope}`,
          },
          { executor: sqlExecutor(tx) },
        );
        woken.push(...matchedRuns);
      }
      return woken[0] ? { result: "answered", runId: woken[0] } : { result: "early" };
    });
  }

  /** Keeps what was in the newest requests only; one the worker hasn't read yet is left alone. */
  async function forgetOldData(automationId: string) {
    await ctx.db.execute(sql`
      update webhook_request set data = null
      where automation_id = ${automationId} and data is not null and result <> 'received'
        and id < (select id from webhook_request
                  where automation_id = ${automationId} and data is not null
                  order by id desc offset ${webhookLimits.keepData - 1} limit 1)`);
  }

  return { tooMany, note, read, once, answer };
}

const waitStep = (config: unknown): WaitWebhookConfig[] => {
  const parsed = waitWebhookSchema.safeParse(config);
  return parsed.success ? [parsed.data] : [];
};

export function automationWebhookRoutes(ctx: AppContext) {
  const app = new Hono();
  const { tooMany, note, read, once, answer } = receiver(ctx);
  const router = ctx.kairos.workflow(automationWorkflows.router, async () => {
    throw new Error("Routing runs in the worker");
  });

  async function find(secret: string) {
    if (!/^[\w-]{32}$/.test(secret)) return null;
    const H = schema.automationWebhook;
    const a = schema.automation;
    const v = schema.automationVersion;
    const [hook] = await ctx.db
      .select({
        automationId: a.id,
        organizationId: a.organizationId,
        branchId: a.branchId,
        status: a.status,
        live: v.definition,
        headerName: H.headerName,
        headerSecret: H.headerSecret,
      })
      .from(H)
      .innerJoin(a, eq(a.id, H.automationId))
      .leftJoin(v, eq(v.id, a.liveVersionId))
      .where(eq(H.secretHash, hashSecret(secret)))
      .limit(1);
    return hook ?? null;
  }

  /** Whether this request may come in at all: a real link, not too many, and with the secret header. */
  async function admit(c: Context, waitName?: string) {
    const hook = await find(c.req.param("secret") ?? "");
    if (!hook) return unknownLink(c);
    if (hook.status === "archived")
      return c.json({ error: "archived", message: "The automation behind this link was archived." }, 410);
    const full = await tooMany(c, hook.automationId);
    if (full) return full;
    if (hook.headerName && hook.headerSecret) {
      const want = decryptSecretJson<{ value: string }>(
        hook.headerSecret,
        ctx.config.CHANNEL_SECRET_KEY ?? "",
      ).value;
      if (!same(c.req.header(hook.headerName) ?? "", want)) {
        await note(hook, "wrong_header", { waitName });
        return c.json(
          { error: "wrong_header", message: `The ${hook.headerName} header is missing or wrong.` },
          401,
        );
      }
    }
    return hook;
  }

  for (const path of ["/:secret", "/:secret/:name"])
    app.get(path, async (c) => ((await find(c.req.param("secret") ?? "")) ? linkWorks(c) : unknownLink(c)));

  app.on(["POST", "PUT"], "/:secret", async (c) => {
    const hook = await admit(c);
    if (hook instanceof Response) return hook;
    const got = await read(c, hook);
    if (got instanceof Response) return got;

    const trigger = hook.live ? migrateDefinition(hook.live).trigger : null;
    const asleep: WebhookResult | null = !trigger
      ? "not_published"
      : hook.status !== "live"
        ? "paused"
        : !isWebhookTrigger(trigger)
          ? "other_start"
          : null;
    if (asleep || !trigger || !isWebhookTrigger(trigger)) {
      const id = await note(hook, asleep ?? "other_start", { data: got.data });
      return c.json({ received: true, id }, 202);
    }

    // One line per person, so two events about someone new don't both add them.
    const person = webhookPerson(trigger, got.data);
    return once(c, hook, got, {}, async (tx, id) => {
      await ctx.kairos.start(
        router,
        {
          kind: "webhook",
          organizationId: hook.organizationId,
          branchId: hook.branchId,
          automationId: hook.automationId,
          requestId: id,
        },
        {
          tenantId: hook.organizationId,
          serialKey: person.phone ? `webhook:${hook.branchId}:${person.phone}` : `webhook:${id}`,
          idempotencyKey: `webhook:${id}`,
          labels: { requestId: id },
          executor: sqlExecutor(tx),
        },
      );
      return { result: "received" };
    });
  });

  // An answer for whoever waits for this value at the step called :name.
  app.on(["POST", "PUT"], "/:secret/:name", async (c) => {
    const name = c.req.param("name");
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) return unknownLink(c);
    const hook = await admit(c, name);
    if (hook instanceof Response) return hook;
    const got = await read(c, hook, { waitName: name });
    if (got instanceof Response) return got;

    // The step as it was in every published version: runs finish on the one they started with.
    const found = (await ctx.db.execute(sql`
      select distinct node -> 'config' as config
      from automation_version v, jsonb_array_elements(v.definition -> 'nodes') node
      where v.automation_id = ${hook.automationId}
        and node ->> 'type' = 'wait_webhook' and node -> 'config' ->> 'saveAs' = ${name}`)) as unknown as {
      config: unknown;
    }[];
    const steps = found.flatMap((r) => waitStep(r.config));
    const matching = steps.filter((s) => s.by === "match");
    if (!matching.length) {
      const id = await note(hook, steps.length ? "test" : "not_published", {
        waitName: name,
        data: got.data,
      });
      return c.json({ received: true, id }, 202);
    }
    const byScope = new Map<string, WaitWebhookConfig[]>();
    for (const s of matching) {
      const scope = matchScope(hook.automationId, name, readAnswerPart(got.data, s.matchPath));
      if (scope) byScope.set(scope, [...(byScope.get(scope) ?? []), s]);
    }
    if (!byScope.size) {
      const id = await note(hook, "no_match", { waitName: name, data: got.data });
      return c.json({ received: true, id }, 202);
    }
    const waiting = [...byScope].map(([scope, of]) => ({ scope, parts: answerParts(of, got.data) }));
    return answer(c, hook, name, got, waiting, name);
  });

  return app;
}

/** A customer's own link, {{callback.<name>}}: only the business's system has it. */
export function automationAnswerRoutes(ctx: AppContext) {
  const app = new Hono();
  const { tooMany, note, read, answer } = receiver(ctx);

  /** The run a link belongs to. It's gone 30 days after it ended. */
  async function find(token: string) {
    const link = readAnswerLink(ctx.config.CHANNEL_SECRET_KEY ?? "", token);
    const run = link ? (await ctx.kairos.getRun(link.runId))?.run : null;
    if (!link || !run || run.workflow !== automationWorkflows.run.name) return null;
    const input = run.input as unknown as AutomationRunInput;
    const v = schema.automationVersion;
    const [version] = await ctx.db
      .select({ definition: v.definition })
      .from(v)
      .where(eq(v.id, input.versionId))
      .limit(1);
    if (!version) return null;
    return {
      ...link,
      automationId: input.automationId,
      organizationId: run.tenant_id,
      contactId: input.contactId,
      ended: ["completed", "failed", "cancelled"].includes(run.status),
      steps: migrateDefinition(version.definition)
        .nodes.filter((n) => n.type === "wait_webhook" && n.config.saveAs === link.name)
        .flatMap((n) => waitStep(n.config)),
    };
  }

  app.get("/:token", async (c) => ((await find(c.req.param("token"))) ? linkWorks(c) : unknownLink(c)));

  app.on(["POST", "PUT"], "/:token", async (c) => {
    const link = await find(c.req.param("token"));
    if (!link) return unknownLink(c);
    const full = await tooMany(c, link.automationId);
    if (full) return full;
    // "Done" can be all there is to say: the link already tells who it's about.
    const got = await read(c, link, { waitName: link.name, emptyIsFine: true });
    if (got instanceof Response) return got;
    if (link.ended) {
      const id = await note(link, "ended", {
        waitName: link.name,
        data: got.data,
        runId: link.runId,
        contactId: link.contactId,
      });
      return c.json({ received: true, id }, 202);
    }
    const waiting = [{ scope: answerScope(link.runId, link.name), parts: answerParts(link.steps, got.data) }];
    return answer(c, link, link.name, got, waiting, `${link.runId}:${link.name}`);
  });

  return app;
}

const linkWorks = (c: Context) => c.text("This link works. Send data to it with POST.");
const unknownLink = (c: Context) =>
  c.json({ error: "unknown_link", message: "This link doesn't exist any more." }, 404);

/** Compared in the same time whatever is wrong with it. */
function same(got: string, want: string) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(got), hash(want));
}

/** The body (or, when it's empty, what follows "?") as data, with the text it was made from. */
async function readData(c: Context): Promise<Read | "too_big" | "empty" | null> {
  if (Number(c.req.header("content-length") ?? 0) > webhookLimits.bytes) return "too_big";
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > webhookLimits.bytes) return "too_big";
  const type = c.req.header("content-type") ?? "";
  const query = new URL(c.req.url).searchParams;
  if (!bytes.byteLength) {
    const data = readFormFields(query);
    return data ? { data, raw: query.toString() } : "empty";
  }
  if (/^multipart\/form-data/i.test(type)) {
    const form = await new Response(bytes, { headers: { "content-type": type } })
      .formData()
      .catch(() => null);
    // Attached files aren't kept, only the fields.
    const fields = [...(form ?? [])].filter((f): f is [string, string] => typeof f[1] === "string");
    const data = readFormFields(fields);
    return data ? { data, raw: JSON.stringify(fields) } : null;
  }
  const raw = new TextDecoder().decode(bytes);
  const data = readWebhookBody(type, raw);
  return data ? { data, raw } : null;
}
