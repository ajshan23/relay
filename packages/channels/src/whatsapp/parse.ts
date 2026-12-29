import type {
  ChannelIdentity,
  ConversationTarget,
  DeliveryStatus,
  GroupEvent,
  MediaRef,
  MessageContent,
  MessageContext,
  NormalizedEvent,
  ProviderError,
} from "../types";
import { whatsappTier } from "./broadcast-errors";
import { whatsappPurpose, whatsappReason, whatsappTemplateStatus } from "./templates";

/*
 * Turns a WhatsApp Cloud API webhook into Relay events. Iterates every entry, change, message and
 * status (never index 0 only), tolerates missing optional fields, and keeps unknown message types
 * as "unsupported" instead of dropping them. Field names: research/01-whatsapp-cloud-api.md and
 * ~/Desktop/flowflex/META_WHATSAPP_WEBHOOK_PAYLOADS.md.
 */

type Json = Record<string, unknown>;

const asObject = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const asArray = (v: unknown): Json[] => (Array.isArray(v) ? v.map(asObject) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const seconds = (v: unknown): Date => new Date((num(v) ?? 0) * 1000);

function errorsOf(v: unknown): ProviderError[] {
  return asArray(v).map((e) => ({
    code: num(e.code) ?? 0,
    title: str(e.title),
    message: str(e.message),
    details: str(asObject(e.error_data).details),
  }));
}

function media(v: unknown): MediaRef {
  const m = asObject(v);
  return {
    providerMediaId: str(m.id) ?? "",
    mimeType: str(m.mime_type),
    sha256: str(m.sha256),
    fileName: str(m.filename),
    caption: str(m.caption),
  };
}

function content(msg: Json): MessageContent {
  const type = str(msg.type) ?? "unsupported";
  switch (type) {
    case "text":
      return { type: "text", text: str(asObject(msg.text).body) ?? "" };
    case "image":
    case "video":
      return { type, media: media(msg[type]) };
    case "sticker":
      return {
        type: "sticker",
        media: media(msg.sticker),
        animated: asObject(msg.sticker).animated === true,
      };
    case "audio":
      return { type: "audio", media: media(msg.audio), voice: asObject(msg.audio).voice === true };
    case "document":
      return { type: "document", media: media(msg.document) };
    case "location": {
      const l = asObject(msg.location);
      return {
        type: "location",
        latitude: num(l.latitude) ?? 0,
        longitude: num(l.longitude) ?? 0,
        name: str(l.name),
        address: str(l.address),
        url: str(l.url),
      };
    }
    case "contacts":
      return { type: "contacts", contacts: asArray(msg.contacts) };
    case "button": {
      const b = asObject(msg.button);
      return { type: "button", payload: str(b.payload) ?? "", text: str(b.text) ?? "" };
    }
    case "interactive":
      return interactive(asObject(msg.interactive));
    case "order": {
      const o = asObject(msg.order);
      return {
        type: "order",
        catalogId: str(o.catalog_id),
        text: str(o.text),
        items: asArray(o.product_items).map((i) => ({
          productId: str(i.product_retailer_id) ?? "",
          quantity: num(i.quantity) ?? 0,
          price: num(i.item_price) ?? 0,
          currency: str(i.currency) ?? "",
        })),
      };
    }
    default: {
      const reason = str(asObject(msg.unsupported).type) ?? (type === "unsupported" ? null : type);
      return { type: "unsupported", reason };
    }
  }
}

function interactive(i: Json): MessageContent {
  const kind = str(i.type);
  if (kind === "button_reply" || kind === "list_reply") {
    const r = asObject(i[kind]);
    return {
      type: "interactive",
      kind,
      id: str(r.id) ?? "",
      title: str(r.title) ?? "",
      description: str(r.description),
    };
  }
  if (kind === "nfm_reply") {
    const r = asObject(i.nfm_reply);
    const raw = str(r.response_json) ?? "";
    let response: Record<string, unknown> | null = null;
    try {
      response = raw ? asObject(JSON.parse(raw)) : null;
    } catch {
      response = null;
    }
    return { type: "interactive", kind: "flow_reply", name: str(r.name) ?? "", response, responseRaw: raw };
  }
  if (kind === "call_permission_reply") {
    const r = asObject(i.call_permission_reply);
    return { type: "interactive", kind: "call_permission_reply", response: str(r.response) ?? "", data: r };
  }
  return { type: "unsupported", reason: kind ? `interactive:${kind}` : "interactive" };
}

function context(msg: Json): MessageContext {
  const c = asObject(msg.context);
  const product = asObject(c.referred_product);
  const referral = asObject(msg.referral);
  return {
    replyToExternalId: str(c.id),
    forwarded: c.forwarded === true,
    frequentlyForwarded: c.frequently_forwarded === true,
    referredProduct:
      str(product.catalog_id) && str(product.product_retailer_id)
        ? {
            catalogId: str(product.catalog_id) as string,
            productId: str(product.product_retailer_id) as string,
          }
        : null,
    adReferral: Object.keys(referral).length ? referral : null,
  };
}

/**
 * The sender of a message. The business-scoped user id (BSUID) is preferred because the phone
 * number can be hidden for username users; the phone is kept when Meta shares it.
 */
function identity(msg: Json, contacts: Json[], scope: string): ChannelIdentity | null {
  const fromUserId = str(msg.from_user_id);
  const from = str(msg.from);
  const contact =
    contacts.find((c) => (fromUserId && str(c.user_id) === fromUserId) || (from && str(c.wa_id) === from)) ??
    (contacts.length === 1 ? contacts[0] : undefined) ??
    {};
  const userId = fromUserId ?? str(contact.user_id);
  const phone = str(contact.wa_id) ?? from;
  const externalId = userId ?? phone;
  if (!externalId) return null;
  const profile = asObject(contact.profile);
  return { externalId, scope, phone, username: str(profile.username), profileName: str(profile.name) };
}

/** A group participant as the group webhooks describe them (BSUID always, phone sometimes). */
function participant(p: Json, scope: string): ChannelIdentity | null {
  const userId = str(p.user_id);
  const phone = str(p.wa_id) ?? (str(p.input)?.match(/^\+?\d+$/) ? str(p.input) : null);
  const externalId = userId ?? phone;
  if (!externalId) return null;
  return { externalId, scope, phone, username: str(p.username), profileName: null };
}

function conversationOf(msg: Json): ConversationTarget {
  const groupId = str(msg.group_id);
  return groupId ? { kind: "group", groupExternalId: groupId } : { kind: "direct" };
}

const groupFields = new Set([
  "group_lifecycle_update",
  "group_participants_update",
  "group_settings_update",
  "group_status_update",
]);

/** The four WhatsApp group webhook fields, turned into Relay's channel-agnostic group events. */
function groupEvents(
  base: { channel: "whatsapp"; accountExternalId: string },
  value: Json,
  scope: string,
): GroupEvent[] {
  const out: GroupEvent[] = [];
  for (const g of asArray(value.groups)) {
    const type = str(g.type);
    const common = {
      ...base,
      groupExternalId: str(g.group_id),
      requestId: str(g.request_id),
      at: seconds(g.timestamp),
    };
    const errors = errorsOf(g.errors);
    const people = (v: unknown) =>
      asArray(v)
        .map((p) => participant(p, scope))
        .filter((p): p is ChannelIdentity => !!p);

    if (type === "group_create") {
      if (errors.length) out.push({ ...common, kind: "group.failed", operation: "create", errors });
      else
        out.push({
          ...common,
          kind: "group.created",
          subject: str(g.subject),
          description: str(g.description),
          inviteLink: str(g.invite_link),
          joinApprovalMode: str(g.join_approval_mode),
        });
    } else if (type === "group_delete") {
      out.push(
        errors.length
          ? { ...common, kind: "group.failed", operation: "delete", errors }
          : { ...common, kind: "group.deleted" },
      );
    } else if (type === "group_participants_add") {
      out.push({
        ...common,
        kind: "group.participants_added",
        participants: people(g.added_participants),
        reason: str(g.reason),
      });
    } else if (type === "group_participants_remove") {
      const by = str(g.initiated_by);
      out.push({
        ...common,
        kind: "group.participants_removed",
        participants: people(g.removed_participants),
        initiatedBy: by === "business" || by === "participant" ? by : null,
        failed: asArray(g.failed_participants).flatMap((f) => {
          const p = participant(f, scope);
          return p ? [{ participant: p, errors: errorsOf(f.errors) }] : [];
        }),
      });
    } else if (type === "group_join_request_created" || type === "group_join_request_revoked") {
      const p = participant(g, scope);
      const requestExternalId = str(g.join_request_id);
      if (!p || !requestExternalId) continue;
      out.push({
        ...common,
        kind: type === "group_join_request_created" ? "group.join_requested" : "group.join_request_withdrawn",
        requestExternalId,
        participant: p,
      });
    } else if (type === "group_suspend") {
      out.push({ ...common, kind: "group.suspended" });
    } else if (type === "group_suspend_cleared") {
      out.push({ ...common, kind: "group.restored" });
    } else if (g.group_subject || g.group_description || g.profile_picture) {
      // Settings results: each section reports success on its own.
      const section = (v: unknown) => asObject(v);
      const subject = section(g.group_subject);
      const description = section(g.group_description);
      const picture = section(g.profile_picture);
      const ok = (x: Json) => Object.keys(x).length > 0 && x.update_successful !== false;
      const sectionErrors = [
        ...errorsOf(subject.errors),
        ...errorsOf(description.errors),
        ...errorsOf(picture.errors),
        ...errors,
      ];
      const changed = {
        ...(ok(subject) && str(subject.text) !== null ? { subject: str(subject.text) as string } : {}),
        ...(ok(description) && str(description.text) !== null
          ? { description: str(description.text) as string }
          : {}),
        ...(ok(picture) ? { iconChanged: true } : {}),
      };
      if (!Object.keys(changed).length && sectionErrors.length) {
        out.push({ ...common, kind: "group.failed", operation: "update", errors: sectionErrors });
      } else {
        out.push({ ...common, kind: "group.updated", ...changed, errors: sectionErrors });
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ coexistence (phone app) */

type Base = { channel: "whatsapp"; accountExternalId: string };
const digits = (v: string | null) => (v ? v.replace(/\D/g, "") || null : null);

/** A customer as the coexistence webhooks describe them: BSUID when present, else the phone. */
function customerOf(
  scope: string,
  userId: string | null,
  phone: string | null,
  username: string | null,
  name: string | null,
) {
  const externalId = userId ?? phone;
  return externalId ? { externalId, scope, phone, username, profileName: name } : null;
}

/** smb_app_state_sync: the phone app's contacts (add, or remove). */
function contactSync(base: Base, value: Json, scope: string): NormalizedEvent {
  const contacts: {
    action: "add" | "remove";
    identity: NonNullable<ReturnType<typeof customerOf>>;
    fullName: string | null;
  }[] = [];
  for (const item of asArray(value.state_sync)) {
    if (str(item.type) !== "contact") continue;
    const c = asObject(item.contact);
    const identity = customerOf(
      scope,
      str(c.user_id),
      digits(str(c.phone_number)),
      str(c.username),
      str(c.full_name) ?? str(c.first_name),
    );
    if (!identity) continue;
    contacts.push({
      action: str(item.action) === "remove" ? "remove" : "add",
      identity,
      fullName: str(c.full_name) ?? str(c.first_name),
    });
  }
  return { ...base, kind: "contacts.synced", scope, contacts };
}

/** Message content for phone-app messages; media in history arrives as a placeholder. */
function phoneAppContent(msg: Json): MessageContent {
  if (str(msg.type) === "media_placeholder")
    return {
      type: "unsupported",
      reason: "media_placeholder",
    };
  return content(msg);
}

/** history: chunks of the phone app's old chats, in any order, with progress (100 = all sent). */
function historyEvents(base: Base, value: Json, scope: string): NormalizedEvent[] {
  const out: NormalizedEvent[] = [];
  const business = digits(str(asObject(value.metadata).display_phone_number));
  for (const chunk of asArray(value.history)) {
    const meta = asObject(chunk.metadata);
    let count = 0;
    for (const thread of asArray(chunk.threads)) {
      const ctx = asObject(thread.context);
      const msgs = asArray(thread.messages);
      const userId =
        str(ctx.user_id) ?? msgs.map((m) => str(m.from_user_id)).find((v): v is string => !!v) ?? null;
      const customer = customerOf(
        scope,
        userId,
        digits(str(ctx.wa_id) ?? str(thread.id)),
        str(ctx.username),
        null,
      );
      if (!customer) continue;
      for (const msg of msgs) {
        const from = digits(str(msg.from));
        const outbound = !!str(msg.to) || (business !== null && from === business);
        out.push({
          ...base,
          kind: "message.phone_app",
          source: "history",
          externalId: str(msg.id) ?? "",
          sentAt: seconds(msg.timestamp),
          direction: outbound ? "outbound" : "inbound",
          customer,
          content: phoneAppContent(msg),
          status: str(asObject(msg.history_context).status),
        });
        count++;
      }
    }
    out.push({
      ...base,
      kind: "history.progress",
      scope,
      phase: num(meta.phase),
      chunkOrder: num(meta.chunk_order),
      progress: num(meta.progress),
      messages: count,
      errors: errorsOf(chunk.errors),
    });
  }
  return out;
}

/** smb_message_echoes: replies the business just sent from the phone app. */
function echoEvents(base: Base, value: Json, scope: string): NormalizedEvent[] {
  const contacts = asArray(value.contacts);
  const out: NormalizedEvent[] = [];
  for (const msg of asArray(value.message_echoes)) {
    const toUserId = str(msg.to_user_id);
    const to = digits(str(msg.to));
    const known = contacts.find(
      (c) => (toUserId && str(c.user_id) === toUserId) || (to && str(c.wa_id) === to),
    );
    const customer = customerOf(
      scope,
      toUserId ?? str(known?.user_id),
      to ?? digits(str(known?.wa_id)),
      str(asObject(known?.profile).username),
      str(asObject(known?.profile).name),
    );
    if (!customer) continue;
    out.push({
      ...base,
      kind: "message.phone_app",
      source: "echo",
      externalId: str(msg.id) ?? "",
      sentAt: seconds(msg.timestamp),
      direction: "outbound",
      customer,
      content: phoneAppContent(msg),
      status: null,
    });
  }
  return out;
}

/**
 * calls: a call started (connect, with the customer's SDP offer or the answer to ours), ended
 * (terminate), or progressed (statuses of a call we placed). The customer is whichever side isn't the
 * business number; Meta's samples swap from/to between call directions.
 */
function callEvents(base: Base, value: Json, scope: string): NormalizedEvent[] {
  const contacts = asArray(value.contacts);
  const business = digits(str(asObject(value.metadata).display_phone_number));
  const out: NormalizedEvent[] = [];

  for (const call of asArray(value.calls)) {
    const callId = str(call.id);
    const event = str(call.event);
    if (!callId || !event) continue;
    const direction = str(call.direction) === "BUSINESS_INITIATED" ? "outbound" : "inbound";
    const from = digits(str(call.from));
    const to = digits(str(call.to));
    const phone = from && from !== business ? from : to && to !== business ? to : null;
    const userId = str(call.from_user_id) ?? str(call.to_user_id) ?? str(call.recipient_user_id);
    const known =
      contacts.find(
        (c) => (userId && str(c.user_id) === userId) || (phone && digits(str(c.wa_id)) === phone),
      ) ?? (contacts.length === 1 ? contacts[0] : undefined);
    const customer = customerOf(
      scope,
      userId ?? str(known?.user_id),
      phone ?? digits(str(known?.wa_id)),
      str(asObject(known?.profile).username),
      str(asObject(known?.profile).name),
    );
    const at = seconds(call.timestamp);

    if (event === "connect") {
      if (!customer) continue;
      const s = asObject(call.session);
      const type = str(s.sdp_type);
      const sdp = str(s.sdp);
      out.push({
        ...base,
        kind: "call.connect",
        callId,
        direction,
        at,
        customer,
        session: sdp && (type === "offer" || type === "answer") ? { type, sdp } : null,
        payload: str(call.deeplink_payload) ?? str(call.cta_payload),
        ourCallId: str(call.biz_opaque_callback_data),
      });
    } else if (event === "call_recording_available") {
      const audio = asObject(asObject(call.call_recording).audio);
      const id = str(audio.id);
      if (id)
        out.push({
          ...base,
          kind: "call.recording",
          callId,
          ourCallId: str(call.biz_opaque_callback_data),
          media: { providerMediaId: id, sha256: str(audio.sha256), mimeType: str(audio.mime_type) },
        });
    } else if (event === "call_transcript_available" || event === "call_transcription_available") {
      // Live webhooks say "call_transcript_available"; Meta's docs say "call_transcription_available".
      const doc = asObject(asObject(call.call_transcript).document);
      const id = str(doc.id);
      if (id)
        out.push({
          ...base,
          kind: "call.transcript",
          callId,
          ourCallId: str(call.biz_opaque_callback_data),
          document: { providerMediaId: id, sha256: str(doc.sha256) },
        });
    } else if (event === "terminate") {
      const start = num(call.start_time);
      const end = num(call.end_time);
      const errors = errorsOf(call.errors ?? value.errors);
      out.push({
        ...base,
        kind: "call.terminate",
        callId,
        direction,
        at,
        customer,
        outcome: str(call.status)?.toUpperCase() === "FAILED" || errors.length ? "failed" : "completed",
        startedAt: start ? new Date(start * 1000) : null,
        endedAt: end ? new Date(end * 1000) : null,
        durationSec: start ? num(call.duration) : null,
        errors,
        ourCallId: str(call.biz_opaque_callback_data),
      });
    }
  }

  for (const s of asArray(value.statuses)) {
    if (str(s.type) !== "call") continue;
    const status = str(s.status)?.toLowerCase();
    const callId = str(s.id);
    if (!callId || (status !== "ringing" && status !== "accepted" && status !== "rejected")) continue;
    out.push({
      ...base,
      kind: "call.status",
      callId,
      at: seconds(s.timestamp),
      status,
      ourCallId: str(s.biz_opaque_callback_data),
    });
  }
  return out;
}

export function parseWhatsAppWebhook(payload: unknown): NormalizedEvent[] {
  const body = asObject(payload);
  if (body.object !== "whatsapp_business_account") return [];
  const events: NormalizedEvent[] = [];

  for (const entry of asArray(body.entry)) {
    const scope = str(entry.id) ?? "";
    for (const change of asArray(entry.changes)) {
      const field = str(change.field) ?? "";
      const value = asObject(change.value);
      const metadata = asObject(value.metadata);
      const accountExternalId = str(metadata.phone_number_id) ?? "";
      const base = { channel: "whatsapp" as const, accountExternalId };

      // Template reviews arrive on the business account, not a number.
      if (field === "message_template_status_update") {
        const id =
          str(value.message_template_id) ??
          (typeof value.message_template_id === "number" ? String(value.message_template_id) : null);
        if (id)
          events.push({
            channel: "whatsapp",
            kind: "template.status_changed",
            templateExternalId: id,
            status: whatsappTemplateStatus(str(value.event) ?? undefined),
            reason: whatsappReason(str(value.reason), str(asObject(value.other_info).description)),
            purpose: whatsappPurpose(str(value.message_template_category)),
            at: new Date(),
          });
        continue;
      }
      // Meta moved a template to another category. A notice a day ahead has correct_category as well, and
      // new_category is then still the one it has now.
      if (field === "template_category_update") {
        const id = String(value.message_template_id ?? "");
        const purpose = whatsappPurpose(str(value.new_category));
        const next = whatsappPurpose(str(value.correct_category));
        // Seconds since 1970, as a number (or, in other webhooks, as text).
        const due = Number(value.category_update_timestamp);
        if (id && purpose)
          events.push({
            channel: "whatsapp",
            kind: "template.purpose_changed",
            templateExternalId: id,
            purpose,
            ...(next && next !== purpose
              ? { next: { purpose: next, at: due > 0 ? new Date(due * 1000) : null } }
              : {}),
            at: new Date(),
          });
        continue;
      }
      // A template's quality changed (RED leads to a pause, then disabling).
      if (field === "message_template_quality_update") {
        const id = String(value.message_template_id ?? "");
        const q = str(value.new_quality_score)?.toUpperCase();
        if (id)
          events.push({
            channel: "whatsapp",
            kind: "template.quality_changed",
            templateExternalId: id,
            quality: q === "GREEN" || q === "YELLOW" || q === "RED" ? q : null,
            at: new Date(),
          });
        continue;
      }
      // A number's quality was flagged or cleared, or its limit changed.
      if (field === "phone_number_quality_update") {
        const phone = (str(value.display_phone_number) ?? "").replace(/\D/g, "") || null;
        events.push({
          channel: "whatsapp",
          kind: "account.health",
          scope,
          phone,
          quality: str(value.event)?.toUpperCase() ?? null,
          ...(str(value.current_limit) ? { dailyLimit: whatsappTier(str(value.current_limit)) } : {}),
          at: new Date(),
        });
        continue;
      }
      // The portfolio's daily limit changed (-1: unlimited).
      if (field === "business_capability_update") {
        const limit = value.max_daily_conversations_per_business ?? value.max_daily_conversation_per_phone;
        if (typeof limit === "number")
          events.push({
            channel: "whatsapp",
            kind: "account.health",
            scope,
            phone: null,
            dailyLimit: limit,
            at: new Date(),
          });
        continue;
      }
      if (groupFields.has(field)) {
        events.push(...groupEvents(base, value, scope));
        continue;
      }
      if (field === "smb_app_state_sync") {
        events.push(contactSync(base, value, scope));
        continue;
      }
      if (field === "history") {
        events.push(...historyEvents(base, value, scope));
        continue;
      }
      if (field === "smb_message_echoes") {
        events.push(...echoEvents(base, value, scope));
        continue;
      }
      if (field === "calls") {
        events.push(...callEvents(base, value, scope));
        continue;
      }
      if (field !== "messages") {
        events.push({
          ...base,
          kind: "account.update",
          scope,
          field,
          data: value,
          errors: errorsOf(value.errors),
        });
        continue;
      }

      const contacts = asArray(value.contacts);

      for (const msg of asArray(value.messages)) {
        const externalId = str(msg.id) ?? "";
        const at = seconds(msg.timestamp);
        const type = str(msg.type);

        if (type === "system") {
          const s = asObject(msg.system);
          events.push({
            ...base,
            kind: "contact.changed",
            at,
            scope,
            previousExternalId: str(s.previous_user_id) ?? str(msg.from_user_id) ?? str(msg.from),
            newExternalId: str(s.user_id) ?? str(s.wa_id),
            newPhone: str(s.wa_id),
            description: str(s.body),
          });
          continue;
        }

        // Edits and deletions point at an earlier message (coexistence numbers only).
        if (type === "edit") {
          const e = asObject(msg.edit);
          const target = str(e.original_message_id);
          if (target)
            events.push({
              ...base,
              kind: "message.edited",
              targetExternalId: target,
              content: content(asObject(e.message)),
              at,
            });
          continue;
        }
        if (type === "revoke") {
          const target = str(asObject(msg.revoke).original_message_id);
          if (target) events.push({ ...base, kind: "message.revoked", targetExternalId: target, at });
          continue;
        }

        const from = identity(msg, contacts, scope);
        if (!from) continue;

        if (type === "reaction") {
          const r = asObject(msg.reaction);
          events.push({
            ...base,
            kind: "reaction",
            externalId,
            at,
            from,
            conversation: conversationOf(msg),
            targetExternalId: str(r.message_id) ?? "",
            emoji: str(r.emoji),
          });
          continue;
        }

        events.push({
          ...base,
          kind: "message.received",
          externalId,
          sentAt: at,
          from,
          conversation: conversationOf(msg),
          content: content(msg),
          context: context(msg),
          errors: errorsOf(msg.errors),
        });
      }

      for (const s of asArray(value.statuses)) {
        const status = str(s.status) as DeliveryStatus | null;
        if (!status || !["sent", "delivered", "read", "played", "failed"].includes(status)) continue;
        const pricing = asObject(s.pricing);
        events.push({
          ...base,
          kind: "message.status",
          externalId: str(s.id) ?? "",
          status,
          at: seconds(s.timestamp),
          ourMessageId: str(s.biz_opaque_callback_data),
          recipient:
            str(s.recipient_type) === "group"
              ? {
                  kind: "group",
                  groupExternalId: str(s.recipient_id) ?? "",
                  participant: participant(
                    { user_id: s.recipient_participant_user_id, wa_id: s.recipient_participant_id },
                    scope,
                  ),
                }
              : { kind: "direct", externalId: str(s.recipient_user_id) ?? str(s.recipient_id) },
          errors: errorsOf(s.errors),
          pricing: Object.keys(pricing).length
            ? { category: str(pricing.category), type: str(pricing.type) }
            : null,
        });
      }

      // Top-level errors without messages or statuses (account or app problems).
      if (
        !asArray(value.messages).length &&
        !asArray(value.statuses).length &&
        asArray(value.errors).length
      ) {
        events.push({
          ...base,
          kind: "account.update",
          scope,
          field: "errors",
          data: value,
          errors: errorsOf(value.errors),
        });
      }
    }
  }
  return events;
}
