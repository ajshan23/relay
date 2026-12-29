import { newId, publishInboxEvent } from "@relay/core";
import { canAnywhere } from "@relay/core/permissions";
import { templateLibrary } from "@relay/core/template-library";
import {
  authContent,
  checkTemplate,
  purposeNotice,
  slugify,
  type TemplateContent,
  type TemplateDefinition,
  type TemplateLimits,
  templateNameKey,
  templateVariables,
} from "@relay/core/templates";
import { and, asc, eq, followChannelPurpose, inArray, isNotNull, or, schema, sql } from "@relay/db";
import { Hono } from "hono";
import { z } from "zod";
import { accountRef, channels, providerFailure } from "../../channels";
import type { AppContext } from "../../context";
import { enqueue } from "../../lib/enqueue";
import { requireSession } from "../auth/session";
import { type Access, type AccessEnv, can, fail, type Permission, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";

/*
 * Message templates. A template is written once and published to the channels a business picks;
 * each channel copy has its own review state. Owners, admins and branch managers manage templates;
 * everyone in the business can use ready ones in the inbox.
 */

const header = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("text"), text: z.string().max(200) }),
    z.object({ kind: z.enum(["image", "video", "document"]), attachmentId: z.string().nullable() }),
  ])
  .nullable();
const button = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reply"), text: z.string().max(60) }),
  z.object({ kind: z.literal("link"), text: z.string().max(60), url: z.string().max(2000) }),
  z.object({ kind: z.literal("call"), text: z.string().max(60), phone: z.string().max(30) }),
  z.object({ kind: z.literal("copy"), text: z.string().max(60) }),
]);
const auth = z.object({
  securityNote: z.boolean(),
  expiresInMinutes: z.number().int().min(1).max(90).nullable(),
  buttonText: z.string().max(60),
});
const content = z.object({
  header,
  body: z.string().max(2000),
  footer: z.string().max(200).nullable(),
  buttons: z.array(button).max(10),
  auth: auth.optional(),
});
const templateBody = z.object({
  name: z.string().trim().min(1, "Give the template a name").max(80),
  language: z.string().trim().min(2).max(10).default("en"),
  purpose: z.enum(["updates", "marketing", "login"]),
  content,
  variables: z.array(z.object({ name: z.string().max(60), example: z.string().max(200) })).max(20),
  /** Channels to publish to now. Leave out to save a draft. */
  channelIds: z.array(z.string()).optional(),
});

type Template = typeof schema.messageTemplate.$inferSelect;
type Account = typeof schema.channelAccount.$inferSelect;
type Tx = Parameters<Parameters<AppContext["db"]["transaction"]>[0]>[0];

export function templateRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx), async (c, next) => {
    if (!canAnywhere(c.var.access, "templates.view")) return fail(c, 403, "forbidden");
    await next();
  });

  /** Templates live on numbers: a person sees and manages the ones on their numbers. */
  async function canManage(access: Access) {
    return canAnywhere(access, "templates.manage");
  }
  const onNumber = (access: Access, perm: Permission, a: Pick<Account, "id" | "branchId">) =>
    can(access, perm, { branchId: a.branchId, channelId: a.id });

  /** The numbers the template is on (published or not). */
  async function copiesOf(templateIds: string[]) {
    if (!templateIds.length) return [];
    return ctx.db
      .select({
        templateId: schema.templateChannel.templateId,
        id: schema.channelAccount.id,
        branchId: schema.channelAccount.branchId,
      })
      .from(schema.templateChannel)
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.templateChannel.channelAccountId))
      .where(inArray(schema.templateChannel.templateId, templateIds));
  }
  /** May they see (or manage) this template: every number it's on must be theirs. A draft on no number: anyone with the permission. */
  async function mayTouch(access: Access, perm: Permission, templateId: string) {
    const copies = await copiesOf([templateId]);
    if (!copies.length) return canAnywhere(access, perm);
    return perm === "templates.view"
      ? copies.some((x) => onNumber(access, perm, x))
      : copies.every((x) => onNumber(access, perm, x));
  }

  const announce = (organizationId: string, templateId: string, moved = false) =>
    publishInboxEvent(ctx.redis, organizationId, {
      type: "template.updated",
      templateId,
      ...(moved ? { moved } : {}),
    });

  /** The templates of the business that the channel moved (or will move), which this person manages. */
  async function movedTemplates(access: Access) {
    const t = schema.messageTemplate;
    const rows = await ctx.db
      .select()
      .from(t)
      .where(and(eq(t.organizationId, access.orgId), or(isNotNull(t.purposeFrom), isNotNull(t.purposeNext))))
      .orderBy(sql`coalesce(${t.purposeNextAt}, ${t.purposeChangedAt}) desc nulls last`);
    const copies = await copiesOf(rows.map((r) => r.id));
    return rows.flatMap((r) => {
      const notice = purposeNotice(r);
      const mine = copies.filter((x) => x.templateId === r.id);
      return notice && mine.length && mine.every((x) => onNumber(access, "templates.manage", x))
        ? [{ id: r.id, name: r.name, notice }]
        : [];
    });
  }

  /** The business's channels with what their templates can hold (null: no templates). */
  async function orgChannels(orgId: string) {
    const rows = await ctx.db
      .select()
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.organizationId, orgId))
      .orderBy(asc(schema.channelAccount.createdAt));
    return rows.map((a) => ({ account: a, limits: channels().get(a.type)?.capabilities.templates ?? null }));
  }

  async function withChannels(templates: Template[]) {
    const ids = templates.map((t) => t.id);
    const copies = ids.length
      ? await ctx.db
          .select({
            templateId: schema.templateChannel.templateId,
            channelId: schema.templateChannel.channelAccountId,
            channelName: schema.channelAccount.displayName,
            channelType: schema.channelAccount.type,
            status: schema.templateChannel.status,
            reason: schema.templateChannel.reason,
            submittedAt: schema.templateChannel.submittedAt,
            decidedAt: schema.templateChannel.decidedAt,
          })
          .from(schema.templateChannel)
          .innerJoin(
            schema.channelAccount,
            eq(schema.channelAccount.id, schema.templateChannel.channelAccountId),
          )
          .where(inArray(schema.templateChannel.templateId, ids))
      : [];
    return templates.map((t) => ({
      id: t.id,
      name: t.name,
      slug: t.slug,
      language: t.language,
      purpose: t.purpose,
      purposeNotice: purposeNotice(t),
      content: t.content,
      variables: t.variables,
      source: t.source,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      channels: copies.filter((c) => c.templateId === t.id).map(({ templateId: _, ...c }) => c),
    }));
  }

  async function findTemplate(orgId: string, id: string) {
    const [t] = await ctx.db
      .select()
      .from(schema.messageTemplate)
      .where(and(eq(schema.messageTemplate.id, id), eq(schema.messageTemplate.organizationId, orgId)))
      .limit(1);
    return t ?? null;
  }

  type Named = { id: string; name: string; slug: string; language: string };
  /**
   * Saves a template while nobody else in the business can save one, so two people (or a double click)
   * can't both take a name. `save` gets the templates there are now.
   */
  async function whileNamesHold<T>(orgId: string, save: (tx: Tx, rows: Named[]) => Promise<T>) {
    return ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`template-names:${orgId}`}))`);
      const t = schema.messageTemplate;
      const rows = await tx
        .select({ id: t.id, name: t.name, slug: t.slug, language: t.language })
        .from(t)
        .where(eq(t.organizationId, orgId));
      return save(tx, rows);
    });
  }

  /**
   * The other templates with this name in this language: it's free when there are none. One name in two
   * languages is fine: that's how translations of a template are kept.
   */
  function sameName(rows: Named[], name: string, language: string, except?: string) {
    const key = templateNameKey(name);
    return rows.filter((r) => r.id !== except && r.language === language && templateNameKey(r.name) === key);
  }

  /** What to say when a name is taken. A template they can't see isn't described. */
  async function nameTaken(access: Access, same: Named[]) {
    for (const r of same)
      if (await mayTouch(access, "templates.view", r.id))
        return `You already have a template called “${r.name}”. Choose another name, or open that one to change it or send it to another number.`;
    return "Your business already has a template with this name, on a number you don't manage. Choose another name.";
  }

  /**
   * A slug not used yet in this language. Names are unique, but a renamed template keeps its slug, and
   * names without Latin letters all start from "template": then a number is added.
   */
  function freeSlug(rows: Named[], name: string, language: string, except?: string) {
    const base = slugify(name);
    const used = new Set(rows.filter((r) => r.id !== except && r.language === language).map((r) => r.slug));
    if (!used.has(base)) return base;
    for (let i = 2; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
  }

  /** The first free name for a copy: "Trial ended (copy)", "Trial ended (copy 2)"… */
  function copyName(rows: Named[], t: Template) {
    const base = t.name
      .replace(/ \(copy(?: \d+)?\)$/, "")
      .slice(0, 68)
      .trim();
    for (let i = 1; ; i++) {
      const name = `${base} (copy${i > 1 ? ` ${i}` : ""})`;
      if (!sameName(rows, name, t.language).length) return name;
    }
  }

  /** Keep only examples for details the content uses, adding empty ones for new details. */
  function tidyVariables(c: TemplateContent, vars: { name: string; example: string }[]) {
    return templateVariables(c).map((name) => ({
      name,
      example: vars.find((v) => v.name === name)?.example ?? "",
    }));
  }

  /**
   * Publishes (or republishes) a template to channels. Checks it against each channel's rules first,
   * then queues one job per scope (accounts sharing templates are published together).
   */
  async function publish(access: Access, template: Template, channelIds: string[]) {
    const all = (await orgChannels(template.organizationId)).filter(({ account }) =>
      onNumber(access, "templates.manage", account),
    );
    const chosen = all.filter((c) => channelIds.includes(c.account.id));
    if (chosen.length !== channelIds.length) return { error: "Some of those channels were not found." };
    const unsupported = chosen.find((c) => !c.limits);
    if (unsupported) return { error: `${unsupported.account.displayName} doesn't support templates.` };
    for (const c of chosen) {
      const issues = checkTemplate(
        {
          name: template.name,
          content: template.content as unknown as TemplateContent,
          variables: template.variables,
        },
        c.limits as TemplateLimits,
      );
      if (issues.length) return { error: issues[0]?.message ?? "Check the template.", issues };
      if (!(c.limits as TemplateLimits).purposes.includes(template.purpose as never))
        return { error: `${c.account.displayName} doesn't accept that purpose.` };
    }
    const scopes = new Map<string, Account>();
    for (const { account } of chosen) {
      const adapter = channels().get(account.type);
      const scope = adapter?.templates?.scope(accountRef(account)) ?? account.id;
      scopes.set(scope, account);
      await ctx.db
        .insert(schema.templateChannel)
        .values({
          id: newId("templateChannel"),
          organizationId: template.organizationId,
          templateId: template.id,
          channelAccountId: account.id,
          scope,
          status: "in_review",
        })
        .onConflictDoUpdate({
          target: [schema.templateChannel.templateId, schema.templateChannel.channelAccountId],
          set: { status: "in_review", reason: null, error: null, scope, updatedAt: new Date() },
        });
    }
    for (const scope of scopes.keys()) {
      await enqueue(
        ctx.queues.templates,
        "publish",
        { action: "publish", templateId: template.id, scope },
        {
          attempts: 5,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: 500,
        },
      );
    }
    await announce(template.organizationId, template.id);
    return { ok: true as const };
  }

  // The templates and the channels they can go to.
  app.get("/", async (c) => {
    const orgId = c.var.access.orgId;
    const rows = await ctx.db
      .select()
      .from(schema.messageTemplate)
      .where(eq(schema.messageTemplate.organizationId, orgId))
      .orderBy(sql`${schema.messageTemplate.updatedAt} desc`);
    const access = c.var.access;
    const chans = (await orgChannels(orgId)).filter(({ account }) =>
      onNumber(access, "templates.view", account),
    );
    const copies = await copiesOf(rows.map((r) => r.id));
    const seen = rows.filter((r) => {
      const mine = copies.filter((x) => x.templateId === r.id);
      return mine.length
        ? mine.some((x) => onNumber(access, "templates.view", x))
        : canAnywhere(access, "templates.view");
    });
    return c.json({
      templates: await withChannels(seen),
      channels: chans.map(({ account, limits }) => ({
        id: account.id,
        name: account.displayName,
        type: account.type,
        phone: account.displayPhone,
        status: account.status,
        limits,
      })),
      canManage: await canManage(c.var.access),
    });
  });

  app.get("/library", (c) => c.json({ library: templateLibrary }));

  // Templates the channel moved to another purpose, or says it will, that nobody has marked as read.
  app.get("/notices", async (c) =>
    c.json({ notices: (await movedTemplates(c.var.access)).filter((t) => !t.notice.seen) }),
  );

  // "Got it": read for the whole business. The template keeps saying what happened.
  app.post("/notices/seen", async (c) => {
    const access = c.var.access;
    const parsed = await parseBody(c, z.object({ ids: z.array(z.string()).min(1).max(500) }));
    if ("error" in parsed) return parsed.error;
    const ids = (await movedTemplates(access))
      .filter((t) => !t.notice.seen && parsed.data.ids.includes(t.id))
      .map((t) => t.id);
    if (ids.length) {
      await ctx.db
        .update(schema.messageTemplate)
        .set({ purposeSeenAt: new Date() })
        .where(inArray(schema.messageTemplate.id, ids));
      // One is enough: it refreshes every template on the screens that are open.
      await announce(access.orgId, ids[0] as string);
    }
    return c.json({ seen: ids.length });
  });

  app.get("/:id", async (c) => {
    const t = await findTemplate(c.var.access.orgId, c.req.param("id"));
    if (!t || !(await mayTouch(c.var.access, "templates.view", t.id))) return fail(c, 404, "not_found");
    const [one] = await withChannels([t]);
    return c.json({ template: one });
  });

  app.post("/", async (c) => {
    const access = c.var.access;
    if (!(await canManage(access)))
      return fail(c, 403, "forbidden", "You don't have access to add templates.");
    const parsed = await parseBody(c, templateBody);
    if ("error" in parsed) return parsed.error;
    // Authentication templates: the wording comes from the settings, never from the client.
    const b =
      parsed.data.purpose === "login" && parsed.data.content.auth
        ? { ...parsed.data, content: authContent(parsed.data.content.auth) as typeof parsed.data.content }
        : parsed.data;
    const id = newId("template");
    const saved = await whileNamesHold(access.orgId, async (tx, rows) => {
      const same = sameName(rows, b.name, b.language);
      if (same.length) return { same };
      const [template] = await tx
        .insert(schema.messageTemplate)
        .values({
          id,
          organizationId: access.orgId,
          name: b.name,
          slug: freeSlug(rows, b.name, b.language),
          language: b.language,
          purpose: b.purpose,
          content: b.content as unknown as Record<string, unknown>,
          variables: tidyVariables(b.content as TemplateContent, b.variables),
          createdByUserId: access.userId,
        })
        .returning();
      return { template };
    });
    if (saved.same) return fail(c, 409, "name_taken", await nameTaken(access, saved.same));
    const { template } = saved;
    if (!template) return fail(c, 500, "internal_error");
    if (b.channelIds?.length) {
      const result = await publish(access, template, b.channelIds);
      if ("error" in result) {
        // Keep the draft so nothing typed is lost; say what to fix.
        const [one] = await withChannels([template]);
        return c.json(
          { template: one, error: "not_published", message: result.error, issues: result.issues ?? [] },
          422,
        );
      }
    }
    await announce(access.orgId, id);
    const [one] = await withChannels([template]);
    return c.json({ template: one }, 201);
  });

  // Change a template. Published copies are sent for review again.
  app.patch("/:id", async (c) => {
    const access = c.var.access;
    if (!(await canManage(access))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(c, templateBody);
    if ("error" in parsed) return parsed.error;
    const t = await findTemplate(access.orgId, c.req.param("id"));
    if (!t) return fail(c, 404, "not_found");
    if (!(await mayTouch(access, "templates.manage", t.id)))
      return fail(c, 403, "forbidden", "This template is on a number you don't manage.");
    // Authentication templates: the wording comes from the settings, never from the client.
    const b =
      parsed.data.purpose === "login" && parsed.data.content.auth
        ? { ...parsed.data, content: authContent(parsed.data.content.auth) as typeof parsed.data.content }
        : parsed.data;
    const published = await ctx.db
      .select({ channelId: schema.templateChannel.channelAccountId, status: schema.templateChannel.status })
      .from(schema.templateChannel)
      .where(and(eq(schema.templateChannel.templateId, t.id), isNotNull(schema.templateChannel.externalId)));
    // Channels know a template by its name, so the name and language are fixed once it is published.
    const fixed = published.length > 0;
    // Once approved, the channel's category counts and can't be changed: a page opened before the channel
    // moved it still sends the old one.
    const settled = published.some((p) => p.status === "ready" || p.status === "paused");
    if (settled && b.purpose !== t.purpose && (b.purpose === "login" || t.purpose === "login"))
      return fail(
        c,
        409,
        "purpose_fixed",
        "An approved template can't change to or from Authentication. Duplicate it and send the copy.",
      );
    // Templates that shared a name before names had to be unique can still be changed under it.
    const language = fixed ? t.language : b.language;
    const named = templateNameKey(b.name) !== templateNameKey(t.name) || language !== t.language;
    const saved = await whileNamesHold(access.orgId, async (tx, rows) => {
      const same = named ? sameName(rows, b.name, language, t.id) : [];
      if (same.length) return { same };
      const [template] = await tx
        .update(schema.messageTemplate)
        .set({
          name: b.name,
          purpose: settled ? t.purpose : b.purpose,
          // Somebody chose another purpose here: what the channel did before is no longer the story.
          ...(!settled && b.purpose !== t.purpose
            ? {
                purposeFrom: null,
                purposeChangedAt: null,
                purposeNext: null,
                purposeNextAt: null,
                purposeSeenAt: null,
              }
            : {}),
          content: b.content as unknown as Record<string, unknown>,
          variables: tidyVariables(b.content as TemplateContent, b.variables),
          ...(fixed ? {} : { language, slug: freeSlug(rows, b.name, language, t.id) }),
          updatedAt: new Date(),
        })
        .where(eq(schema.messageTemplate.id, t.id))
        .returning();
      return { template };
    });
    if (saved.same) return fail(c, 409, "name_taken", await nameTaken(access, saved.same));
    const { template } = saved;
    if (!template) return fail(c, 500, "internal_error");
    const targets = [...new Set([...published.map((p) => p.channelId), ...(b.channelIds ?? [])])];
    if (targets.length) {
      const result = await publish(access, template, targets);
      if ("error" in result) {
        const [one] = await withChannels([template]);
        return c.json(
          { template: one, error: "not_published", message: result.error, issues: result.issues ?? [] },
          422,
        );
      }
    }
    await announce(access.orgId, t.id);
    const [one] = await withChannels([template]);
    return c.json({ template: one });
  });

  app.post("/:id/publish", async (c) => {
    const access = c.var.access;
    if (!(await canManage(access))) return fail(c, 403, "forbidden");
    const parsed = await parseBody(
      c,
      z.object({ channelIds: z.array(z.string()).min(1, "Choose a channel") }),
    );
    if ("error" in parsed) return parsed.error;
    const t = await findTemplate(access.orgId, c.req.param("id"));
    if (!t) return fail(c, 404, "not_found");
    if (!(await mayTouch(access, "templates.manage", t.id)))
      return fail(c, 403, "forbidden", "This template is on a number you don't manage.");
    const allowedIds = new Set(
      (await orgChannels(access.orgId))
        .filter(({ account }) => onNumber(access, "templates.manage", account))
        .map(({ account }) => account.id),
    );
    if (parsed.data.channelIds.some((id) => !allowedIds.has(id)))
      return fail(c, 403, "forbidden", "You can only publish to numbers you manage.");
    const result = await publish(access, t, parsed.data.channelIds);
    if ("error" in result)
      return c.json({ error: "not_published", message: result.error, issues: result.issues ?? [] }, 422);
    const [one] = await withChannels([t]);
    return c.json({ template: one });
  });

  /**
   * Asks each channel where the template stands now, for when its own news (a webhook) is late or got
   * lost. Anyone who sees the template may ask; nothing changes on the channel.
   */
  app.post("/:id/refresh", async (c) => {
    const access = c.var.access;
    const t = await findTemplate(access.orgId, c.req.param("id"));
    if (!t || !(await mayTouch(access, "templates.view", t.id))) return fail(c, 404, "not_found");
    const copies = await ctx.db
      .select({ copy: schema.templateChannel, account: schema.channelAccount })
      .from(schema.templateChannel)
      .innerJoin(schema.channelAccount, eq(schema.channelAccount.id, schema.templateChannel.channelAccountId))
      .where(and(eq(schema.templateChannel.templateId, t.id), isNotNull(schema.templateChannel.externalId)));
    // Numbers that share templates share the channel's id: ask once.
    const byId = new Map<string, typeof copies>();
    for (const x of copies) {
      const id = x.copy.externalId as string;
      byId.set(id, [...(byId.get(id) ?? []), x]);
    }
    if (!byId.size) return fail(c, 409, "not_published", "This template hasn't reached a channel yet.");
    const definition: TemplateDefinition = {
      slug: t.slug,
      language: t.language,
      purpose: t.purpose as TemplateDefinition["purpose"],
      content: t.content as unknown as TemplateContent,
      variables: t.variables,
    };
    /** The channel still has the version from before the last change here. */
    let earlier = false;
    let moved = false;
    for (const [externalId, group] of byId) {
      const first = group.find((x) => onNumber(access, "templates.view", x.account));
      const adapter = first ? channels().get(first.account.type) : null;
      if (!first || !adapter?.templates) continue;
      let now: Awaited<ReturnType<typeof adapter.templates.check>>;
      try {
        now = await adapter.templates.check(accountRef(first.account), externalId, definition);
      } catch (err) {
        const answer = providerFailure(c, err);
        if (answer) return answer;
        throw err;
      }
      // True for the approved version even while a change here waits: it's what the channel goes by.
      if (now.status === "ready" || now.status === "paused")
        moved = (await followChannelPurpose(ctx.db, externalId, now.purpose)).length > 0 || moved;
      const at = new Date();
      for (const { copy } of group) {
        // A change that is still on its way, or that the channel refused, isn't there yet: the approved
        // version is the old one, so this one must not turn ready.
        const refused = !!copy.error && now.same !== true;
        const onItsWay = copy.status === "in_review" && now.same === false;
        if (now.status === "ready" && (refused || onItsWay)) {
          earlier = true;
          continue;
        }
        const decided = now.status === "ready" || now.status === "needs_changes";
        await ctx.db
          .update(schema.templateChannel)
          .set({
            status: now.status,
            reason: now.status === "ready" || now.status === "in_review" ? null : now.reason,
            error: null,
            ...(decided && copy.status !== now.status ? { decidedAt: at } : {}),
            updatedAt: at,
          })
          // Only if nothing (a webhook, a new save) changed it while we asked. Postgres keeps
          // microseconds and a JS date doesn't, so compare to the millisecond.
          .where(
            and(
              eq(schema.templateChannel.id, copy.id),
              sql`date_trunc('milliseconds', ${schema.templateChannel.updatedAt}) = ${copy.updatedAt.toISOString()}::timestamp`,
            ),
          );
      }
    }
    await announce(access.orgId, t.id, moved);
    const [one] = await withChannels([(await findTemplate(access.orgId, t.id)) ?? t]);
    return c.json({ template: one, earlier });
  });

  app.post("/:id/duplicate", async (c) => {
    const access = c.var.access;
    if (!(await canManage(access))) return fail(c, 403, "forbidden");
    const t = await findTemplate(access.orgId, c.req.param("id"));
    if (!t) return fail(c, 404, "not_found");
    if (!(await mayTouch(access, "templates.manage", t.id)))
      return fail(c, 403, "forbidden", "This template is on a number you don't manage.");
    const copy = await whileNamesHold(access.orgId, async (tx, rows) => {
      const name = copyName(rows, t);
      const [row] = await tx
        .insert(schema.messageTemplate)
        .values({
          id: newId("template"),
          organizationId: access.orgId,
          name,
          slug: freeSlug(rows, name, t.language),
          language: t.language,
          purpose: t.purpose,
          content: t.content,
          variables: t.variables,
          createdByUserId: access.userId,
        })
        .returning();
      return row;
    });
    if (!copy) return fail(c, 500, "internal_error");
    await announce(access.orgId, copy.id);
    const [one] = await withChannels([copy]);
    return c.json({ template: one }, 201);
  });

  // Delete everywhere: from the channels it was published to, then from Relay.
  app.delete("/:id", async (c) => {
    const access = c.var.access;
    if (!(await canManage(access))) return fail(c, 403, "forbidden");
    const t = await findTemplate(access.orgId, c.req.param("id"));
    if (!t) return fail(c, 404, "not_found");
    if (!(await mayTouch(access, "templates.manage", t.id)))
      return fail(c, 403, "forbidden", "This template is on a number you don't manage.");
    const copies = await ctx.db
      .select()
      .from(schema.templateChannel)
      .where(and(eq(schema.templateChannel.templateId, t.id), isNotNull(schema.templateChannel.externalId)));
    const seen = new Set<string>();
    for (const copy of copies) {
      if (!copy.externalId || seen.has(copy.externalId)) continue;
      seen.add(copy.externalId);
      await enqueue(
        ctx.queues.templates,
        "remove",
        {
          action: "remove",
          channelAccountId: copy.channelAccountId,
          externalId: copy.externalId,
          slug: t.slug,
        },
        {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: 500,
        },
      );
    }
    await ctx.db.delete(schema.messageTemplate).where(eq(schema.messageTemplate.id, t.id));
    await announce(access.orgId, t.id);
    return c.body(null, 204);
  });

  // Bring in templates that already exist on the business's channels (e.g. made in WhatsApp Manager).
  app.post("/sync", async (c) => {
    const access = c.var.access;
    if (!(await canManage(access))) return fail(c, 403, "forbidden");
    const chans = (await orgChannels(access.orgId)).filter(
      (x) => x.limits && x.account.status === "active" && onNumber(access, "templates.manage", x.account),
    );
    for (const { account } of chans)
      await enqueue(
        ctx.queues.templates,
        "sync",
        { action: "sync", channelAccountId: account.id },
        {
          attempts: 3,
          backoff: { type: "exponential", delay: 5_000 },
          removeOnComplete: true,
          removeOnFail: 500,
        },
      );
    return c.json({ queued: chans.length }, 202);
  });

  return app;
}
