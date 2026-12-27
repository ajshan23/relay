import { createHash, timingSafeEqual } from "node:crypto";
import { decryptSecretJson, newId } from "@relay/core";
import {
  automationWorkflows,
  migrateDefinition,
  type WebhookResult,
  webhookLimits,
} from "@relay/core/automations";
import { isWebhookTrigger, readFormFields, readWebhookBody, webhookPerson } from "@relay/core/webhook";
import { and, eq, schema, sql, sqlExecutor } from "@relay/db";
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

export function automationWebhookRoutes(ctx: AppContext) {
  const app = new Hono();
  const router = ctx.kairos.workflow(automationWorkflows.router, async () => {
    throw new Error("Routing runs in the worker");
  });

  app.get("/:secret", (c) => c.text("This link works. Send data to it with POST."));

  app.on(["POST", "PUT"], "/:secret", async (c) => {
    const secret = c.req.param("secret");
    const H = schema.automationWebhook;
    const a = schema.automation;
    const v = schema.automationVersion;
    const [hook] = /^[\w-]{32}$/.test(secret)
      ? await ctx.db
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
          .limit(1)
      : [];
    if (!hook) return c.json({ error: "unknown_link", message: "This link doesn't exist any more." }, 404);
    if (hook.status === "archived")
      return c.json({ error: "archived", message: "The automation behind this link was archived." }, 410);

    const full = await useUp(ctx, [
      { key: `webhook-in:${hook.automationId}`, max: webhookLimits.perMinute, seconds: 60 },
    ]);
    if (full === "full") {
      c.header("retry-after", "60");
      return c.json(
        {
          error: "too_many",
          message: `At most ${webhookLimits.perMinute} requests a minute. Try again later.`,
        },
        429,
      );
    }

    /** Stores it without starting anything. */
    const note = async (result: WebhookResult, data: unknown = null) => {
      const id = newId("webhookRequest");
      await ctx.db.insert(R).values({
        id,
        organizationId: hook.organizationId,
        automationId: hook.automationId,
        result,
        data,
      });
      return id;
    };

    if (hook.headerName && hook.headerSecret) {
      const want = decryptSecretJson<{ value: string }>(
        hook.headerSecret,
        ctx.config.CHANNEL_SECRET_KEY ?? "",
      ).value;
      if (!same(c.req.header(hook.headerName) ?? "", want)) {
        await note("wrong_header");
        return c.json(
          { error: "wrong_header", message: `The ${hook.headerName} header is missing or wrong.` },
          401,
        );
      }
    }

    const read = await readData(c);
    if (read === "too_big") {
      await note("too_big");
      return c.json(
        { error: "too_big", message: `Send at most ${webhookLimits.bytes / 1024} KB at a time.` },
        413,
      );
    }
    if (!read) {
      await note("unreadable");
      return c.json({ error: "unreadable", message: "Send JSON or form fields." }, 400);
    }

    const trigger = hook.live ? migrateDefinition(hook.live).trigger : null;
    const asleep: WebhookResult | null = !trigger
      ? "not_published"
      : hook.status !== "live"
        ? "paused"
        : !isWebhookTrigger(trigger)
          ? "other_start"
          : null;
    if (asleep || !trigger || !isWebhookTrigger(trigger)) {
      const id = await note(asleep ?? "other_start", read.data);
      await forgetOldData(hook.automationId);
      return c.json({ received: true, id }, 202);
    }

    const eventId = eventIdHeaders.map((h) => c.req.header(h)?.trim()).find(Boolean);
    const eventKey = eventId
      ? `id:${eventId.slice(0, 200)}`
      : `data:${createHash("sha256").update(read.raw).digest("hex")}`;
    // One line per person, so two events about someone new don't both add them.
    const person = webhookPerson(trigger, read.data);
    const id = newId("webhookRequest");
    const repeat = await ctx.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`webhook-in:${hook.automationId}:${eventKey}`}))`,
      );
      const [before] = await tx
        .select({ id: R.id })
        .from(R)
        .where(
          and(
            eq(R.automationId, hook.automationId),
            eq(R.eventKey, eventKey),
            eventId
              ? undefined
              : sql`${R.receivedAt} > now() - ${webhookLimits.sameDataSeconds}::int * interval '1 second'`,
          ),
        )
        .limit(1);
      await tx.insert(R).values({
        id,
        organizationId: hook.organizationId,
        automationId: hook.automationId,
        data: read.data,
        // A repeat keeps no key, so the first one stays the one to compare with.
        eventKey: before ? null : eventKey,
        result: before ? "repeat" : "received",
      });
      if (before) return true;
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
      return false;
    });
    await forgetOldData(hook.automationId);
    return c.json({ received: true, id, ...(repeat ? { repeat: true } : {}) }, 202);
  });

  /** Keeps what was in the newest requests only; one the worker hasn't read yet is left alone. */
  async function forgetOldData(automationId: string) {
    await ctx.db.execute(sql`
      update webhook_request set data = null
      where automation_id = ${automationId} and data is not null and result <> 'received'
        and id < (select id from webhook_request
                  where automation_id = ${automationId} and data is not null
                  order by id desc offset ${webhookLimits.keepData - 1} limit 1)`);
  }

  return app;
}

/** Compared in the same time whatever is wrong with it. */
function same(got: string, want: string) {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(got), hash(want));
}

/** The body (or, when it's empty, what follows "?") as data, with the text it was made from. */
async function readData(c: Context): Promise<{ data: unknown; raw: string } | "too_big" | null> {
  if (Number(c.req.header("content-length") ?? 0) > webhookLimits.bytes) return "too_big";
  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength > webhookLimits.bytes) return "too_big";
  const type = c.req.header("content-type") ?? "";
  const query = new URL(c.req.url).searchParams;
  if (!bytes.byteLength) {
    const data = readFormFields(query);
    return data ? { data, raw: query.toString() } : null;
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
