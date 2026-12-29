import {
  callAnnouncementLanguages,
  GraphError,
  GraphUncertainError,
  setCalling,
  subscribeApp,
} from "@relay/channels";
import { and, asc, eq, isNull, schema, sql } from "@relay/db";
import { Hono } from "hono";
import { z } from "zod";
import { accountRef, metaGraph, providerFailure, channels as registry } from "../../channels";
import type { AppContext } from "../../context";
import { requireFeature } from "../../lib/plan";
import { requireSession } from "../auth/session";
import { type AccessEnv, can, fail, requireOrg } from "../branches/access";
import { parseBody } from "../branches/routes";
import { requireBranch } from "../contacts/shared";
import { websiteChannelRoutes } from "../webchat/manage";
import { emailChannelRoutes, emailMetaForBrowser } from "./email";
import { finishSetup, runEmbeddedSignup, signupBody } from "./embedded-signup";
import { saveWhatsAppChannel } from "./save";

/*
 * Connected channels of the active business. WhatsApp numbers are connected by the business itself
 * through Meta's Embedded Signup (embedded-signup.ts), or by pasting ids and a token (support use).
 * Tokens are checked with Meta, stored encrypted and never returned.
 */

const connectBody = z.object({
  phoneNumberId: z
    .string()
    .trim()
    .regex(/^\d+$/, "phoneNumberId is the numeric id from WhatsApp > API Setup"),
  wabaId: z.string().trim().regex(/^\d+$/, "wabaId is the numeric WhatsApp Business Account id"),
  accessToken: z.string().trim().min(20, "accessToken looks too short"),
  displayName: z.string().trim().max(80).optional(),
  /** The branch the number belongs to (default: the oldest branch). */
  branchId: z.string().optional(),
});

/** What the browser may see of a channel: never the credentials. */
const publicColumns = {
  id: schema.channelAccount.id,
  type: schema.channelAccount.type,
  displayName: schema.channelAccount.displayName,
  displayPhone: schema.channelAccount.displayPhone,
  externalId: schema.channelAccount.externalId,
  status: schema.channelAccount.status,
  statusReason: schema.channelAccount.statusReason,
  branchId: schema.channelAccount.branchId,
  providerMeta: schema.channelAccount.providerMeta,
  settings: schema.channelAccount.settings,
  createdAt: schema.channelAccount.createdAt,
};

export function channelRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv>();
  app.use(requireSession, requireOrg(ctx));
  app.route("/email", emailChannelRoutes(ctx));
  app.route("/website", websiteChannelRoutes(ctx));

  app.get("/", async (c) => {
    const channels = await ctx.db
      .select(publicColumns)
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.organizationId, c.var.access.orgId))
      .orderBy(asc(schema.channelAccount.createdAt));
    return c.json({
      channels: channels
        // Numbers they look after, or chat on.
        .filter((ch) =>
          (["numbers.view", "chats.view", "chats.view_unassigned", "chats.view_all"] as const).some((p) =>
            can(c.var.access, p, { branchId: ch.branchId, channelId: ch.id }),
          ),
        )
        .map((ch) => ({
          ...ch,
          providerMeta: ch.type === "email" ? emailMetaForBrowser(ch.providerMeta) : ch.providerMeta,
          branchIds: [ch.branchId],
          /** Whether this kind of channel can show customers read receipts and "typing…". */
          canShowRead: !!registry().get(ch.type)?.capabilities.readReceipts,
          /** Whether customers can call this number (WhatsApp Calling), once switched on. */
          canCall: ch.type === "whatsapp" && ch.status === "active",
        })),
    });
  });

  // A channel's settings. Owners and admins only.
  app.patch("/:id", async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "You don't have access to change numbers.");
    const parsed = await parseBody(
      c,
      z.object({
        settings: z.object({
          readReceipts: z.boolean().optional(),
          // WhatsApp records and transcribes calls, after telling both sides why (in this language).
          callRecording: z
            .object({
              enabled: z.boolean(),
              purpose: z.string().trim().min(1, "Say why calls are recorded").max(250),
              language: z.enum(callAnnouncementLanguages.map((l) => l.code) as [string, ...string[]]),
            })
            .optional(),
        }),
      }),
    );
    if ("error" in parsed) return parsed.error;
    const ca = schema.channelAccount;
    // Recording is a plan feature: switching it on needs the plan (a number already recording from
    // before a downgrade can still change its wording or turn it off).
    if (parsed.data.settings.callRecording?.enabled) {
      const [now] = await ctx.db
        .select({ settings: ca.settings })
        .from(ca)
        .where(and(eq(ca.id, c.req.param("id")), eq(ca.organizationId, access.orgId)));
      if (!now?.settings?.callRecording?.enabled) {
        const locked = await requireFeature(c, ctx, access.orgId, "callRecording");
        if (locked) return locked;
      }
    }
    const [row] = await ctx.db
      .update(ca)
      .set({
        settings: sql`${ca.settings} || ${JSON.stringify(parsed.data.settings)}::jsonb`,
        updatedAt: new Date(),
      } as never)
      .where(and(eq(ca.id, c.req.param("id")), eq(ca.organizationId, access.orgId)))
      .returning(publicColumns);
    if (!row) return fail(c, 404, "not_found");
    return c.json({ channel: row });
  });

  /**
   * Lets customers call this number on WhatsApp (or stops it). Switching on also makes sure our app
   * hears the number's call webhooks. Meta decides whether the number may take calls (for example a
   * daily messaging limit of 2,000 or more); its answer is passed on in plain words.
   */
  app.patch("/:id/calling", async (c) => {
    const access = c.var.access;
    const parsed = await parseBody(c, z.object({ enabled: z.boolean() }));
    if ("error" in parsed) return parsed.error;
    const ca = schema.channelAccount;
    const [account] = await ctx.db
      .select()
      .from(ca)
      .where(and(eq(ca.id, c.req.param("id")), eq(ca.organizationId, access.orgId)))
      .limit(1);
    if (!account) return fail(c, 404, "not_found");
    if (!can(access, "numbers.manage", { branchId: account.branchId, channelId: account.id }))
      return fail(c, 403, "forbidden", "You don't have access to change numbers.");
    if (account.type !== "whatsapp" || account.status !== "active")
      return fail(c, 422, "not_supported", "Calls work on connected WhatsApp numbers only.");

    const meta = account.providerMeta as {
      wabaId?: string;
      onboarding?: { coexistence?: boolean; subscribedFields?: string[] };
    };
    const token = accountRef(account).credentials.accessToken;
    const enabled = parsed.data.enabled;
    let subscribedFields = meta.onboarding?.subscribedFields;
    try {
      if (enabled && meta.wabaId)
        subscribedFields = await subscribeApp(
          metaGraph(),
          meta.wabaId,
          token,
          !!meta.onboarding?.coexistence,
        );
      await setCalling(metaGraph(), account.externalId, token, enabled);
    } catch (err) {
      if (err instanceof GraphError) {
        const said = String(err.details?.error_user_msg ?? err.message);
        const limit = /2,?000|messaging limit|tier/i.test(said);
        return fail(
          c,
          422,
          "calling_refused",
          limit
            ? `WhatsApp only allows calls on numbers that can message at least 2,000 people a day. ${said}`
            : `WhatsApp didn't allow it: ${said}`,
        );
      }
      if (err instanceof GraphUncertainError)
        return fail(c, 504, "channel_unreachable", "WhatsApp didn't answer. Try again in a moment.");
      throw err;
    }

    const [row] = await ctx.db
      .update(ca)
      .set({
        settings: sql`${ca.settings} || ${JSON.stringify({ calling: enabled })}::jsonb`,
        ...(subscribedFields
          ? {
              providerMeta: sql`jsonb_set(${ca.providerMeta}, '{onboarding,subscribedFields}', ${JSON.stringify(subscribedFields)}::jsonb, true)`,
            }
          : {}),
        updatedAt: new Date(),
      } as never)
      .where(eq(ca.id, account.id))
      .returning(publicColumns);
    return c.json({ channel: row });
  });

  app.post("/whatsapp", async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "You don't have access to connect numbers.");
    const key = ctx.config.CHANNEL_SECRET_KEY;
    if (!key) return fail(c, 503, "not_configured", "CHANNEL_SECRET_KEY is not set on the server.");
    const parsed = await parseBody(c, connectBody);
    if ("error" in parsed) return parsed.error;
    const body = parsed.data;

    // The branch: the one given (it must belong to this business), or the oldest active branch.
    const branches = await ctx.db
      .select({ id: schema.branch.id })
      .from(schema.branch)
      .where(and(eq(schema.branch.organizationId, access.orgId), isNull(schema.branch.archivedAt)))
      .orderBy(asc(schema.branch.createdAt));
    const branchId = body.branchId ?? branches[0]?.id;
    if (!branchId || !branches.some((b) => b.id === branchId))
      return fail(c, 422, "invalid_input", "Pick one of your branches for this number.");

    // Check the credentials with the channel (and subscribe to its webhooks) before storing anything.
    const adapter = registry().get("whatsapp");
    if (!adapter) return fail(c, 501, "not_supported", "WhatsApp is not available.");
    let connected: Awaited<ReturnType<typeof adapter.connect>>;
    try {
      connected = await adapter.connect({
        externalId: body.phoneNumberId,
        credentials: { accessToken: body.accessToken },
        providerMeta: { wabaId: body.wabaId },
      });
    } catch (err) {
      const answer = providerFailure(c, err);
      if (answer) return answer;
      throw err;
    }

    const saved = await saveWhatsAppChannel(ctx, key, {
      orgId: access.orgId,
      phoneNumberId: body.phoneNumberId,
      credentials: { accessToken: body.accessToken },
      displayName: body.displayName ?? connected.displayName,
      displayPhone: connected.displayPhone,
      providerMeta: {
        ...connected.providerMeta,
        onboarding: { method: "manual", coexistence: false, onboardedAt: new Date().toISOString() },
      },
      status: "active",
      branchId,
      allowActive: false,
    });
    if (!saved.ok)
      return fail(c, saved.status, saved.code === "taken" ? "already_connected" : saved.code, saved.message);
    const [channel] = await ctx.db
      .select(publicColumns)
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, saved.id));
    return c.json({ channel: { ...channel, branchIds: [branchId] } }, saved.reconnected ? 200 : 201);
  });

  // Embedded Signup: what the browser needs to open Meta's window (nothing secret).
  app.get("/whatsapp/signup-config", (c) => {
    const cfg = ctx.config;
    // Meta ids are numbers; anything else (a placeholder left in .env) would open a broken Meta window.
    const numeric = (v?: string) => !!v && /^\d+$/.test(v);
    const enabled =
      numeric(cfg.META_APP_ID) &&
      numeric(cfg.META_CONFIG_ID) &&
      !!cfg.META_APP_SECRET &&
      !!cfg.CHANNEL_SECRET_KEY;
    if (cfg.META_CONFIG_ID && !numeric(cfg.META_CONFIG_ID))
      console.warn("META_CONFIG_ID is not a number; Embedded Signup stays off until it is fixed");
    return c.json({
      enabled,
      appId: enabled ? cfg.META_APP_ID : null,
      configId: enabled ? cfg.META_CONFIG_ID : null,
      graphVersion: cfg.META_GRAPH_VERSION,
    });
  });

  // Embedded Signup: the popup finished. Connects the number to the current branch (?branch=).
  app.post("/whatsapp/embedded-signup", requireBranch(ctx), async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "You don't have access to connect numbers.");
    const parsed = await parseBody(c, signupBody);
    if ("error" in parsed) return parsed.error;
    const result = await runEmbeddedSignup(
      ctx,
      { orgId: access.orgId, branchId: c.var.branchId, userId: access.userId },
      parsed.data,
    );
    if (!result.ok) return fail(c, result.status, result.code, result.message);
    const [channel] = await ctx.db
      .select(publicColumns)
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, result.channelId));
    return c.json({ channel, setupError: result.setupError ?? null }, result.reconnected ? 200 : 201);
  });

  // Embedded Signup: "did it finish?" after a dropped answer (the popup's code can't be used twice).
  app.get("/whatsapp/embedded-signup/:attemptId", async (c) => {
    const oa = schema.onboardingAttempt;
    const [row] = await ctx.db
      .select({
        status: oa.status,
        step: oa.step,
        errorCode: oa.errorCode,
        errorMessage: oa.errorMessage,
        channelAccountId: oa.channelAccountId,
      })
      .from(oa)
      .where(and(eq(oa.id, c.req.param("attemptId")), eq(oa.organizationId, c.var.access.orgId)));
    if (!row) return fail(c, 404, "not_found");
    return c.json({ attempt: row });
  });

  // Retries the steps after saving (webhooks, registration) with the stored token.
  app.post("/:id/finish-setup", async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "Only owners and admins can change channels.");
    const [ch] = await ctx.db
      .select({ id: schema.channelAccount.id })
      .from(schema.channelAccount)
      .where(
        and(
          eq(schema.channelAccount.id, c.req.param("id")),
          eq(schema.channelAccount.organizationId, access.orgId),
        ),
      );
    if (!ch) return fail(c, 404, "not_found");
    const done = await finishSetup(ctx, ch.id);
    const [channel] = await ctx.db
      .select(publicColumns)
      .from(schema.channelAccount)
      .where(eq(schema.channelAccount.id, ch.id));
    return c.json({ channel, setupError: done.error ?? null }, done.ok ? 200 : 502);
  });

  // Disconnect: stops sending and receiving, keeps every conversation and message.
  app.delete("/:id", async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "Only owners and admins can disconnect channels.");
    const [row] = await ctx.db
      .update(schema.channelAccount)
      .set({ status: "disconnected", statusReason: "Disconnected by a person", updatedAt: new Date() })
      .where(
        and(
          eq(schema.channelAccount.id, c.req.param("id")),
          eq(schema.channelAccount.organizationId, access.orgId),
        ),
      )
      .returning({ id: schema.channelAccount.id });
    if (!row) return fail(c, 404, "not_found");
    return c.body(null, 204);
  });

  return app;
}
