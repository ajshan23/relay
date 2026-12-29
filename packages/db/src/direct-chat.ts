import { newId } from "@relay/core";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { createDb } from "./client";
import { type channelAccount, contactIdentity as ci, contact as ct, conversation as cv } from "./schema";
import { detailsAreTheirs } from "./typed-details";

type Db = ReturnType<typeof createDb>["db"];

export type DirectChatResult =
  | { ok: true; conversationId: string; created: boolean }
  | { ok: false; status: 403 | 404 | 409 | 422; code: string; message: string };

const no = (status: 403 | 404 | 409 | 422, code: string, message: string): DirectChatResult => ({
  ok: false,
  status,
  code,
  message,
});

/**
 * Finds or creates the contact, their WhatsApp identity and the direct chat on a WhatsApp number,
 * without permission checks (callers check first). Shared by the API (starting a chat, the developer
 * API) and the worker (automations for people who haven't written yet, like a meeting's guests).
 * `scope` is where their WhatsApp id is valid (identityScope in @relay/channels); `fallbackScope` the
 * older one lookups still accept.
 */
export async function openDirectChat(
  db: Db,
  opts: {
    scope: string;
    fallbackScope: string;
    orgId: string;
    branchId: string;
    channel: typeof channelAccount.$inferSelect;
    contactId?: string;
    phone?: string;
    name?: string;
    /** Who a new chat is assigned to; null leaves it unassigned. */
    assignedUserId: string | null;
    /** How a new contact arrived (contact.source). */
    source?: string;
    /** A new chat starts closed when nobody needs to look at it (developer API sends, like codes). */
    newChatStatus?: "open" | "closed";
  },
): Promise<DirectChatResult> {
  const { orgId, branchId, channel } = opts;
  const access = { orgId, userId: opts.assignedUserId };
  const body = { contactId: opts.contactId, phone: opts.phone, name: opts.name };
  // The contact: the one picked, or the branch's contact with this number, or a new one.
  let contact: { id: string; phone: string | null; name: string | null } | undefined;
  if (body.contactId) {
    [contact] = await db
      .select({ id: ct.id, phone: ct.phone, name: ct.name })
      .from(ct)
      .where(and(eq(ct.id, body.contactId), eq(ct.organizationId, access.orgId), eq(ct.branchId, branchId)))
      .limit(1);
    if (!contact) return no(404, "contact_not_found", "That contact isn't in this branch.");
  } else {
    const digits = (body.phone ?? "").replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 15)
      return no(422, "invalid_phone", "Type the number with its country code, like +91 98470 12345.");
    [contact] = await db
      .select({ id: ct.id, phone: ct.phone, name: ct.name })
      .from(ct)
      .where(
        and(
          eq(ct.organizationId, access.orgId),
          eq(ct.branchId, branchId),
          eq(ct.phone, digits),
          detailsAreTheirs,
        ),
      )
      .limit(1);
    if (!contact) {
      const id = newId("contact");
      await db.insert(ct).values({
        id,
        organizationId: access.orgId,
        branchId,
        phone: digits,
        name: body.name || null,
        ...(opts.source ? { source: opts.source } : {}),
      });
      contact = { id, phone: digits, name: body.name || null };
    }
  }

  // Their WhatsApp identity: an existing one (it may only have a WhatsApp user id), or one from the phone.
  const { scope, fallbackScope } = opts;
  const scopes = [...new Set([scope, fallbackScope])];
  let [identity] = await db
    .select({ id: ci.id, contactId: ci.contactId })
    .from(ci)
    .where(
      and(
        eq(ci.contactId, contact.id),
        eq(ci.branchId, branchId),
        eq(ci.channelType, "whatsapp"),
        inArray(ci.scope, scopes),
      ),
    )
    .orderBy(asc(ci.createdAt))
    .limit(1);
  if (!identity) {
    if (!contact.phone)
      return no(
        422,
        "no_phone",
        "This contact has no phone number yet. Add one to message them on WhatsApp.",
      );
    await db
      .insert(ci)
      .values({
        id: newId("contactIdentity"),
        organizationId: access.orgId,
        contactId: contact.id,
        branchId,
        channelType: "whatsapp",
        scope,
        externalId: contact.phone,
        phone: contact.phone,
        profileName: contact.name,
      })
      .onConflictDoNothing();
    [identity] = await db
      .select({ id: ci.id, contactId: ci.contactId })
      .from(ci)
      .where(
        and(
          eq(ci.organizationId, access.orgId),
          eq(ci.branchId, branchId),
          eq(ci.channelType, "whatsapp"),
          eq(ci.scope, scope),
          eq(ci.externalId, contact.phone),
        ),
      )
      .limit(1);
    if (!identity) return no(409, "conflict", "Couldn't set up this contact on WhatsApp. Try again.");
    // That number may already belong to another contact here (an older chat): use their chat then.
  }

  // The chat: existing one, or a new open one assigned to the person starting it.
  const inserted = await db
    .insert(cv)
    .values({
      id: newId("conversation"),
      organizationId: access.orgId,
      branchId,
      channelAccountId: channel.id,
      kind: "direct",
      contactId: identity.contactId,
      contactIdentityId: identity.id,
      status: opts.newChatStatus ?? "open",
      assignedUserId: access.userId,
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
  if (!existing) return no(409, "conflict", "Couldn't open the chat. Try again.");
  return { ok: true, conversationId: existing.id, created: false };
}
