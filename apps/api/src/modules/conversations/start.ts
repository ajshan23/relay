import { identityScope, normalizeEmail } from "@relay/channels";
import { ALWAYS_OPEN, newId } from "@relay/core";
import { and, asc, detailsAreTheirs, eq, inArray, openDirectChat, schema, sql } from "@relay/db";
import { z } from "zod";
import type { AppContext } from "../../context";
import type { Access } from "../branches/access";
import { can } from "../branches/access";

/*
 * Starting a chat from Relay: "New conversation" in the inbox, or "Message on WhatsApp" on a contact.
 * Finds or creates, in this order: the contact (by id, or by phone in the branch), their identity on
 * that channel, and the chat. An existing chat is returned as it is, so nobody gets a duplicate.
 * The first message is sent from the chat itself: outside the 24-hour window that's a template.
 */

export const startBody = z
  .object({
    channelAccountId: z.string().min(1),
    contactId: z.string().optional(),
    /** A number to message when there's no contact yet: digits with country code. */
    phone: z.string().trim().max(30).optional(),
    /** An email address to write to when there's no contact yet (email channels). */
    email: z.string().trim().max(254).optional(),
    name: z.string().trim().max(120).optional(),
  })
  .refine((b) => b.contactId || b.phone || b.email, {
    message: "Pick a contact, or type a number or email.",
  });

export type StartResult =
  | { ok: true; conversationId: string; created: boolean }
  | { ok: false; status: 403 | 404 | 409 | 422; code: string; message: string };

const no = (status: 403 | 404 | 409 | 422, code: string, message: string): StartResult => ({
  ok: false,
  status,
  code,
  message,
});

export async function startConversation(
  ctx: AppContext,
  access: Access,
  branchId: string,
  body: z.infer<typeof startBody>,
): Promise<StartResult> {
  const db = ctx.db;

  // The number to send from: this business's, active, and serving this branch.
  const ca = schema.channelAccount;
  const [channel] = await db
    .select()
    .from(ca)
    .where(and(eq(ca.id, body.channelAccountId), eq(ca.organizationId, access.orgId)))
    .limit(1);
  if (!channel) return no(404, "channel_not_found", "That number doesn't exist.");
  if (channel.status !== "active")
    return no(409, "channel_unavailable", `${channel.displayName} isn't active. Check Settings → Channels.`);
  if (channel.branchId !== branchId)
    return no(409, "wrong_branch", `${channel.displayName} isn't connected to this branch.`);
  if (!can(access, "chats.start", { branchId, channelId: channel.id }))
    return no(403, "forbidden", `You can't start chats on ${channel.displayName}.`);
  if (channel.type === "email")
    return ensureEmailChat(ctx.db, {
      orgId: access.orgId,
      branchId,
      channel,
      contactId: body.contactId,
      email: body.email,
      name: body.name,
      assignedUserId: access.userId,
    });
  if (channel.type !== "whatsapp")
    return no(422, "not_supported", "Starting chats is available on WhatsApp numbers for now.");

  return ensureDirectChat(ctx.db, {
    orgId: access.orgId,
    branchId,
    channel,
    contactId: body.contactId,
    phone: body.phone,
    name: body.name,
    assignedUserId: access.userId,
  });
}

/**
 * Finds or creates the contact, their WhatsApp identity and the direct chat on `channel`, without
 * permission checks (callers check first). Also used by the developer API, which sends as no one.
 */
export async function ensureDirectChat(
  db: AppContext["db"],
  opts: Omit<Parameters<typeof openDirectChat>[1], "scope" | "fallbackScope">,
): Promise<StartResult> {
  const meta = opts.channel.providerMeta as { wabaId?: string };
  const fallbackScope = meta.wabaId ?? opts.channel.externalId;
  return openDirectChat(db, {
    ...opts,
    scope: identityScope(opts.channel.providerMeta, fallbackScope),
    fallbackScope,
  });
}

/**
 * Finds or creates the contact (by id, or by email in the branch), their email identity and the
 * email conversation on `channel`. Email conversations never close for replies (ALWAYS_OPEN).
 */
export async function ensureEmailChat(
  db: AppContext["db"],
  opts: {
    orgId: string;
    branchId: string;
    channel: typeof schema.channelAccount.$inferSelect;
    contactId?: string;
    email?: string;
    name?: string;
    assignedUserId: string | null;
  },
): Promise<StartResult> {
  const { orgId, branchId, channel } = opts;
  const ct = schema.contact;
  let contact: { id: string; email: string | null; name: string | null } | undefined;
  if (opts.contactId) {
    [contact] = await db
      .select({ id: ct.id, email: ct.email, name: ct.name })
      .from(ct)
      .where(and(eq(ct.id, opts.contactId), eq(ct.organizationId, orgId), eq(ct.branchId, branchId)))
      .limit(1);
    if (!contact) return no(404, "contact_not_found", "That contact isn't in this branch.");
  } else {
    const email = normalizeEmail(opts.email);
    if (!email) return no(422, "invalid_email", "Type an email address, like asha@example.com.");
    [contact] = await db
      .select({ id: ct.id, email: ct.email, name: ct.name })
      .from(ct)
      .where(
        and(
          eq(ct.organizationId, orgId),
          eq(ct.branchId, branchId),
          sql`lower(${ct.email}) = ${email}`,
          detailsAreTheirs,
        ),
      )
      .limit(1);
    if (!contact) {
      const id = newId("contact");
      await db.insert(ct).values({ id, organizationId: orgId, branchId, email, name: opts.name || null });
      contact = { id, email, name: opts.name || null };
    }
  }
  const address = normalizeEmail(contact.email);
  if (!address) return no(422, "no_email", "This contact has no email address yet. Add one to email them.");

  const ci = schema.contactIdentity;
  await db
    .insert(ci)
    .values({
      id: newId("contactIdentity"),
      organizationId: orgId,
      contactId: contact.id,
      branchId,
      channelType: "email",
      scope: "email",
      externalId: address,
      username: address,
      profileName: contact.name,
    })
    .onConflictDoNothing();
  const [identity] = await db
    .select({ id: ci.id, contactId: ci.contactId })
    .from(ci)
    .where(
      and(
        eq(ci.organizationId, orgId),
        eq(ci.branchId, branchId),
        eq(ci.channelType, "email"),
        eq(ci.scope, "email"),
        eq(ci.externalId, address),
      ),
    )
    .limit(1);
  if (!identity) return no(409, "conflict", "Couldn't set up this contact for email. Try again.");

  const cv = schema.conversation;
  const inserted = await db
    .insert(cv)
    .values({
      id: newId("conversation"),
      organizationId: orgId,
      branchId,
      channelAccountId: channel.id,
      kind: "direct",
      contactId: identity.contactId,
      contactIdentityId: identity.id,
      status: "open",
      assignedUserId: opts.assignedUserId,
      windowExpiresAt: ALWAYS_OPEN,
    })
    .onConflictDoNothing()
    .returning({ id: cv.id });
  if (inserted[0]) return { ok: true, conversationId: inserted[0].id, created: true };
  const [existing] = await db
    .select({ id: cv.id })
    .from(cv)
    .where(
      and(eq(cv.channelAccountId, channel.id), eq(cv.contactIdentityId, identity.id), eq(cv.kind, "direct")),
    )
    .limit(1);
  if (!existing) return no(409, "conflict", "Couldn't open the conversation. Try again.");
  return { ok: true, conversationId: existing.id, created: false };
}
