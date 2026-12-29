import { type EmailProviderMeta, emailDomain, inboundLocalPart, normalizeEmail } from "@relay/channels";
import { encryptSecret, newId } from "@relay/core";
import { emailAgentModes } from "@relay/core/agents";
import { and, eq, schema, sql } from "@relay/db";
import { reportError } from "@relay/errors";
import { Hono } from "hono";
import { z } from "zod";
import { channels as registry } from "../../channels";
import type { AppContext } from "../../context";
import { type AccessEnv, can, fail } from "../branches/access";
import { parseBody } from "../branches/routes";
import { type BranchEnv, requireBranch } from "../contacts/shared";

/*
 * Email channels. Adding one gives the branch its own address on the inbound domain
 * (lumen-x7k2qd@in.operium.pro); the business forwards its support address there. To reply from its
 * own address, it adds the DKIM records SES gives for its domain; until they check out, replies go out
 * from the Relay address. Instead of forwarding, a business can point its domain's MX at SES: the
 * receipt rule takes mail for every verified domain, and the worker hands an email to the inbox whose
 * verified own address it was sent to. A domain belongs to one business (addressTaken).
 */

const createBody = z.object({
  /** The name customers see on emails. */
  fromName: z.string().trim().min(1, "Give the inbox a name").max(80),
  /** The business's own address (support@theirshop.com). Optional at first. */
  fromAddress: z.string().trim().max(254).optional(),
});

const patchBody = z.object({
  fromName: z.string().trim().min(1).max(80).optional(),
  fromAddress: z.string().trim().max(254).nullable().optional(),
  signature: z.string().max(2000).nullable().optional(),
  /** What the AI agent does with emails to this inbox. */
  emailAgent: z.enum(emailAgentModes).optional(),
});

/** Free mailboxes can't be verified as a domain: their emails would land in spam or be refused. */
const FREE_MAILBOXES = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "zoho.com",
  "yandex.com",
  "rediffmail.com",
]);

/** Relay's own mail/app domains, already verified in the shared SES account. A tenant must not claim
 * one: SES would show it "verified" at once, letting them send as Relay (or another tenant's inbox)
 * and, if its MX points at SES, receive that domain's mail. Matches the domain, its subdomains, and
 * its parents. */
function reservedDomains(ctx: AppContext): string[] {
  const list: string[] = [registry().ses.config.inboundDomain];
  try {
    list.push(new URL(ctx.config.WEB_URL).hostname.toLowerCase());
  } catch {}
  const fromEmail = normalizeEmail(ctx.config.EMAIL_FROM.replace(/^.*<([^>]+)>.*$/, "$1"));
  if (fromEmail) list.push(emailDomain(fromEmail));
  return [...new Set(list.filter(Boolean))];
}

function isReserved(domain: string, reserved: string[]): boolean {
  return reserved.some((r) => domain === r || domain.endsWith(`.${r}`) || r.endsWith(`.${domain}`));
}

function checkFromAddress(
  value: string | null | undefined,
  reserved: string[],
): { address: string | null } | { error: string } {
  if (!value) return { address: null };
  const address = normalizeEmail(value);
  if (!address) return { error: "That isn't an email address." };
  if (FREE_MAILBOXES.has(emailDomain(address)))
    return {
      error:
        "Use an address on your own domain (like support@yourshop.com). Gmail, Outlook and other free addresses can't send through Relay.",
    };
  if (isReserved(emailDomain(address), reserved))
    return { error: "That domain can't be used here. Use an address on your own domain." };
  return { address };
}

export function emailChannelRoutes(ctx: AppContext) {
  const app = new Hono<AccessEnv & BranchEnv>();
  const ca = schema.channelAccount;
  const reserved = reservedDomains(ctx);

  app.post("/", requireBranch(ctx), async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "You don't have access to add channels.");
    const key = ctx.config.CHANNEL_SECRET_KEY;
    if (!key) return fail(c, 503, "not_configured", "CHANNEL_SECRET_KEY is not set on the server.");
    const parsed = await parseBody(c, createBody);
    if ("error" in parsed) return parsed.error;
    const from = checkFromAddress(parsed.data.fromAddress, reserved);
    if ("error" in from) return fail(c, 422, "invalid_from", from.error);
    const takenCreate = from.address ? await addressTaken(ctx, access.orgId, from.address, null) : null;
    if (takenCreate) return fail(c, 409, "address_taken", takenCreate);

    const ses = registry().ses;
    const domain = ses.config.inboundDomain;
    // A fresh address; the random tail makes a clash all but impossible, but check anyway.
    let address = "";
    for (let i = 0; i < 5 && !address; i++) {
      const candidate = `${inboundLocalPart(parsed.data.fromName)}@${domain}`;
      const [taken] = await ctx.db
        .select({ id: ca.id })
        .from(ca)
        .where(and(eq(ca.type, "email"), eq(ca.externalId, candidate)))
        .limit(1);
      if (!taken) address = candidate;
    }
    if (!address) return fail(c, 409, "try_again", "Couldn't make an address. Try again.");

    const meta: EmailProviderMeta = {
      inboundAddress: address,
      fromName: parsed.data.fromName,
      fromAddress: from.address,
      domainStatus: null,
      signature: null,
    };
    if (from.address) Object.assign(meta, await domainCheck(from.address));

    const id = newId("channelAccount");
    const [channel] = await ctx.db
      .insert(ca)
      .values({
        id,
        organizationId: access.orgId,
        type: "email",
        provider: "ses",
        externalId: address,
        displayName: parsed.data.fromName,
        displayPhone: from.address,
        status: "active",
        credentials: encryptSecret({}, key),
        providerMeta: meta,
        branchId: c.var.branchId,
      })
      .returning();
    return c.json({ channel: publicChannel(channel as typeof ca.$inferSelect) }, 201);
  });

  app.patch("/:id", async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "You don't have access to change channels.");
    const parsed = await parseBody(c, patchBody);
    if ("error" in parsed) return parsed.error;
    const account = await find(ctx, access.orgId, c.req.param("id"));
    if (!account) return fail(c, 404, "not_found");
    const meta = { ...(account.providerMeta as unknown as EmailProviderMeta) };
    const body = parsed.data;
    if (body.fromName !== undefined) meta.fromName = body.fromName;
    if (body.signature !== undefined) meta.signature = body.signature?.trim() || null;
    // The form sends the address every time. An unchanged one isn't checked again, so the name and the
    // signature can still be saved when the rules for addresses have changed since.
    const unchanged = !!meta.fromAddress && normalizeEmail(body.fromAddress) === meta.fromAddress;
    if (body.fromAddress !== undefined && !unchanged) {
      const from = checkFromAddress(body.fromAddress, reserved);
      if ("error" in from) return fail(c, 422, "invalid_from", from.error);
      const taken = from.address ? await addressTaken(ctx, access.orgId, from.address, account.id) : null;
      if (taken) return fail(c, 409, "address_taken", taken);
      const sameDomain =
        !!from.address && !!meta.fromAddress && emailDomain(from.address) === emailDomain(meta.fromAddress);
      meta.fromAddress = from.address;
      if (!from.address)
        Object.assign(meta, { domainStatus: null, domainRecords: [], domainCheckedAt: null });
      else if (!sameDomain) Object.assign(meta, await domainCheck(from.address));
    }
    const [row] = await ctx.db
      .update(ca)
      .set({
        providerMeta: meta,
        displayName: meta.fromName ?? account.displayName,
        displayPhone: meta.fromAddress ?? null,
        ...(body.emailAgent
          ? { settings: sql`${ca.settings} || ${JSON.stringify({ emailAgent: body.emailAgent })}::jsonb` }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(ca.id, account.id))
      .returning();
    return c.json({ channel: publicChannel(row as typeof ca.$inferSelect) });
  });

  // Checks the DKIM records again (SES looks them up; it can take a few minutes after adding them).
  app.post("/:id/check-domain", async (c) => {
    const access = c.var.access;
    if (!can(access, "numbers.manage"))
      return fail(c, 403, "forbidden", "You don't have access to change channels.");
    const account = await find(ctx, access.orgId, c.req.param("id"));
    if (!account) return fail(c, 404, "not_found");
    const meta = { ...(account.providerMeta as unknown as EmailProviderMeta) };
    if (!meta.fromAddress) return fail(c, 422, "no_address", "Add your own address first.");
    const taken = await addressTaken(ctx, access.orgId, meta.fromAddress, account.id);
    if (taken) return fail(c, 409, "address_taken", taken);
    Object.assign(meta, await domainCheck(meta.fromAddress));
    const [row] = await ctx.db
      .update(ca)
      .set({ providerMeta: meta, updatedAt: new Date() })
      .where(eq(ca.id, account.id))
      .returning();
    return c.json({ channel: publicChannel(row as typeof ca.$inferSelect) });
  });

  return app;
}

async function find(ctx: AppContext, orgId: string, id: string) {
  const ca = schema.channelAccount;
  const [row] = await ctx.db
    .select()
    .from(ca)
    .where(and(eq(ca.id, id), eq(ca.organizationId, orgId), eq(ca.type, "email")))
    .limit(1);
  return row ?? null;
}

/**
 * A domain belongs to one business, and an address to one inbox. SES keeps one identity per domain for
 * all of Relay, so without this a second business could send as (and, with direct receiving, read the
 * mail of) a domain someone else verified. Returns the reason it's taken, or null.
 */
async function addressTaken(ctx: AppContext, orgId: string, address: string, exceptId: string | null) {
  const ca = schema.channelAccount;
  const rows = await ctx.db
    .select({ id: ca.id, organizationId: ca.organizationId, meta: ca.providerMeta })
    .from(ca)
    .where(
      and(
        eq(ca.type, "email"),
        sql`split_part(lower(${ca.providerMeta}->>'fromAddress'), '@', 2) = ${emailDomain(address)}`,
      ),
    );
  for (const row of rows) {
    if (row.id === exceptId) continue;
    if (row.organizationId !== orgId) return "This domain is already connected to another Relay account.";
    if ((row.meta as Partial<EmailProviderMeta>).fromAddress?.toLowerCase() === address)
      return "Another inbox already uses this address.";
  }
  return null;
}

/** Starts or re-reads SES's check of the business's domain. A failure is shown, not thrown. */
async function domainCheck(fromAddress: string): Promise<Partial<EmailProviderMeta>> {
  try {
    const check = await registry().ses.checkDomain(emailDomain(fromAddress));
    return {
      domainStatus: check.status,
      domainRecords: check.records,
      domainCheckedAt: new Date().toISOString(),
    };
  } catch (err) {
    reportError(err, { area: "email channels", group: "domain check" });
    return { domainStatus: "pending", domainCheckedAt: new Date().toISOString() };
  }
}

function publicChannel(ch: typeof schema.channelAccount.$inferSelect) {
  const { credentials: _, organizationId: __, ...rest } = ch;
  return {
    ...rest,
    providerMeta: emailMetaForBrowser(ch.providerMeta),
    branchIds: [ch.branchId],
    canShowRead: false,
    canCall: false,
  };
}

/** An email channel's meta as the settings screen reads it: plus where to point MX to receive directly. */
export function emailMetaForBrowser(meta: unknown) {
  return {
    ...(meta as Partial<EmailProviderMeta>),
    receiveMx: `inbound-smtp.${registry().ses.config.region}.amazonaws.com`,
  };
}
