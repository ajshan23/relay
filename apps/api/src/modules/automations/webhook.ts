import { randomBytes } from "node:crypto";
import { decryptSecretJson, encryptSecret } from "@relay/core";
import { webhookLimits } from "@relay/core/automations";
import { countryOfPhone } from "@relay/core/phone";
import { and, desc, eq, inArray, isNull, lt, schema, sql } from "@relay/db";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AppContext } from "../../context";
import type { Access, Permission } from "../branches/access";
import { fail } from "../branches/access";
import { parseBody } from "../branches/routes";
import type { BranchEnv } from "../contacts/shared";
import { hashSecret } from "../webhooks/automations";

/*
 * An automation's own link, for "A webhook arrives" (receiving is in ../webhooks/automations.ts).
 *   POST  /api/automations/:id/webhook                its link, made the first time
 *   POST  /api/automations/:id/webhook/replace        a new link; the old one stops working at once
 *   PATCH /api/automations/:id/webhook                a header every request must carry, or none
 *   GET   /api/automations/:id/webhook/latest         the newest request with its data (?wait=<name>: the
 *                                                     newest for that "Wait for a webhook" step)
 *   GET   /api/automations/:id/webhook/requests       what came in (?before=<id>)
 *   GET   /api/automations/:id/webhook/requests/:req  one, with its data
 * For people who edit automations: the link starts it, and requests hold customers' details.
 */

const H = schema.automationWebhook;
const R = schema.webhookRequest;
const PAGE = 50;

const patchBody = z.object({
  header: z
    .object({
      name: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/, "A header name has letters, digits and dashes"),
      value: z
        .string()
        .trim()
        .min(8, "Use at least 8 characters, so nobody can guess it")
        .max(500)
        .regex(/^[\x20-\x7e]+$/, "Use plain letters, digits and signs"),
    })
    .nullable(),
});

type Automation = typeof schema.automation.$inferSelect;

export function registerWebhookRoutes(
  app: Hono<BranchEnv>,
  ctx: AppContext,
  find: (access: Access, branchId: string, id: string, perm: Permission) => Promise<Automation | null>,
) {
  const key = ctx.config.CHANNEL_SECRET_KEY ?? "";
  const mine = (c: Context<BranchEnv>, perm: Permission = "automations.manage") =>
    find(c.var.access, c.var.branchId, c.req.param("id") ?? "", perm);
  /** What's live changes at once, so it needs what publishing needs. */
  const toChange = async (c: Context<BranchEnv>) => {
    const row = await mine(c);
    return row?.status === "live" ? mine(c, "automations.publish") : row;
  };
  const notSetUp = (c: Context<BranchEnv>) =>
    fail(c, 503, "not_set_up", "Links can't be made on this server yet (CHANNEL_SECRET_KEY is missing).");

  const newSecret = () => {
    const value = randomBytes(24).toString("base64url");
    return { secretHash: hashSecret(value), secret: encryptSecret({ value }, key) };
  };
  const view = (row: typeof H.$inferSelect) => ({
    url: `${ctx.config.WEB_URL.replace(/\/+$/, "")}/webhooks/in/${decryptSecretJson<{ value: string }>(row.secret, key).value}`,
    header: row.headerName,
  });

  app.post("/:id/webhook", async (c) => {
    const row = await mine(c);
    if (!row) return fail(c, 404, "not_found");
    if (!key) return notSetUp(c);
    await ctx.db
      .insert(H)
      .values({ automationId: row.id, organizationId: row.organizationId, ...newSecret() })
      .onConflictDoNothing({ target: H.automationId });
    const [hook] = await ctx.db.select().from(H).where(eq(H.automationId, row.id));
    if (!hook) throw new Error("webhook link not saved");
    const [number] = row.channelAccountId
      ? await ctx.db
          .select({ phone: schema.channelAccount.displayPhone })
          .from(schema.channelAccount)
          .where(eq(schema.channelAccount.id, row.channelAccountId))
      : [];
    /** Their customers are usually in the country of their own number. */
    return c.json({ webhook: view(hook), country: countryOfPhone(number?.phone) });
  });

  app.post("/:id/webhook/replace", async (c) => {
    const row = await toChange(c);
    if (!row) return fail(c, 404, "not_found");
    if (!key) return notSetUp(c);
    const [hook] = await ctx.db
      .update(H)
      .set({ ...newSecret(), updatedAt: new Date() })
      .where(eq(H.automationId, row.id))
      .returning();
    return hook ? c.json({ webhook: view(hook) }) : fail(c, 404, "not_found");
  });

  app.patch("/:id/webhook", async (c) => {
    const row = await toChange(c);
    if (!row) return fail(c, 404, "not_found");
    if (!key) return notSetUp(c);
    const parsed = await parseBody(c, patchBody);
    if ("error" in parsed) return parsed.error;
    const { header } = parsed.data;
    const [hook] = await ctx.db
      .update(H)
      .set({
        headerName: header?.name ?? null,
        headerSecret: header ? encryptSecret({ value: header.value }, key) : null,
        updatedAt: new Date(),
      })
      .where(eq(H.automationId, row.id))
      .returning();
    return hook ? c.json({ webhook: view(hook) }) : fail(c, 404, "not_found");
  });

  app.get("/:id/webhook/latest", async (c) => {
    const row = await mine(c);
    if (!row) return fail(c, 404, "not_found");
    const wait = c.req.query("wait");
    const [last] = await ctx.db
      .select({ id: R.id, data: R.data, receivedAt: R.receivedAt })
      .from(R)
      .where(
        and(
          eq(R.automationId, row.id),
          wait ? eq(R.waitName, wait) : isNull(R.waitName),
          sql`${R.data} is not null`,
        ),
      )
      .orderBy(desc(R.id))
      .limit(1);
    return c.json({ request: last ?? null });
  });

  app.get("/:id/webhook/requests", async (c) => {
    const row = await mine(c);
    if (!row) return fail(c, 404, "not_found");
    const before = c.req.query("before");
    const rows = await ctx.db
      .select({
        id: R.id,
        result: R.result,
        waitName: R.waitName,
        contactId: R.contactId,
        runId: R.runId,
        receivedAt: R.receivedAt,
      })
      .from(R)
      .where(and(eq(R.automationId, row.id), before ? lt(R.id, before) : undefined))
      .orderBy(desc(R.id))
      .limit(PAGE + 1);
    const page = rows.slice(0, PAGE);
    const ids = [...new Set(page.flatMap((r) => (r.contactId ? [r.contactId] : [])))];
    const contacts = ids.length
      ? await ctx.db
          .select({ id: schema.contact.id, name: schema.contact.name, phone: schema.contact.phone })
          .from(schema.contact)
          .where(and(eq(schema.contact.organizationId, row.organizationId), inArray(schema.contact.id, ids)))
      : [];
    const byId = new Map(contacts.map((x) => [x.id, x]));
    return c.json({
      requests: page.map(({ contactId, ...r }) => ({
        ...r,
        contact: contactId ? (byId.get(contactId) ?? null) : null,
      })),
      more: rows.length > PAGE,
      keepDays: webhookLimits.keepDays,
    });
  });

  app.get("/:id/webhook/requests/:requestId", async (c) => {
    const row = await mine(c);
    if (!row) return fail(c, 404, "not_found");
    const [r] = await ctx.db
      .select({ id: R.id, data: R.data })
      .from(R)
      .where(and(eq(R.automationId, row.id), eq(R.id, c.req.param("requestId"))))
      .limit(1);
    return r ? c.json({ request: r }) : fail(c, 404, "not_found");
  });
}
