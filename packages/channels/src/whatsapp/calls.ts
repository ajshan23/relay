import { GraphError } from "../meta/errors";
import type { GraphClient } from "../meta/graph";

/*
 * WhatsApp Cloud API Calling. Relay answers a customer's call in the browser of whoever picks it up:
 * the browser makes the SDP answer, and these calls hand it to Meta. Calling is off on a number until
 * it is switched on. Sources: developers.facebook.com/documentation/business-messaging/whatsapp/calling/*
 */

export type CallingSettings = {
  status: "ENABLED" | "DISABLED" | null;
  /** Meta's reasons calling is held back on this number, when there are any. */
  restrictions: { type: string | null; reason: string | null; expiration: number | null }[];
};

/** Reads a number's calling switch and any restrictions on it. */
export async function getCallingSettings(
  graph: GraphClient,
  phoneNumberId: string,
  token: string,
): Promise<CallingSettings> {
  const res = await graph.request<{ calling?: Record<string, unknown> }>(
    "GET",
    `${phoneNumberId}/settings`,
    token,
  );
  const calling = res.calling ?? {};
  const status = calling.status === "ENABLED" || calling.status === "DISABLED" ? calling.status : null;
  const list = (calling.restrictions as { restrictions_list?: Record<string, unknown>[] } | undefined)
    ?.restrictions_list;
  return {
    status,
    restrictions: (list ?? []).map((r) => ({
      type: typeof r.type === "string" ? r.type : null,
      reason: typeof r.reason === "string" ? r.reason : null,
      expiration: typeof r.expiration === "number" ? r.expiration : null,
    })),
  };
}

/**
 * Switches calling on or off for a number. Switching on also turns on callback permission: a customer
 * who calls us lets us call them back for 7 days. Other call settings are left as they are.
 */
export async function setCalling(graph: GraphClient, phoneNumberId: string, token: string, enabled: boolean) {
  const res = await graph.request<{ success?: boolean }>("POST", `${phoneNumberId}/settings`, token, {
    calling: enabled ? { status: "ENABLED", callback_permission_status: "ENABLED" } : { status: "DISABLED" },
  });
  if (res.success === false)
    throw new GraphError("Meta did not change the calling setting", "permanent", 200, undefined, undefined);
}

/*
 * Recording and transcription, done by WhatsApp itself. WhatsApp first plays an announcement to both
 * sides ("This call will be recorded for <purpose>"), in the chosen language; the files arrive by
 * webhook about a minute after the call and are kept by WhatsApp for 7 days only.
 */

/** Languages WhatsApp can announce a recording in (call-recording / call-transcription docs). */
export const callAnnouncementLanguages = [
  { code: "en", label: "English" },
  { code: "en_IN", label: "English (India)" },
  { code: "en_GB", label: "English (UK)" },
  { code: "en_US", label: "English (US)" },
  { code: "hi", label: "Hindi" },
  { code: "kn", label: "Kannada" },
  { code: "te", label: "Telugu" },
  { code: "fr", label: "French" },
  { code: "de", label: "German" },
  { code: "es", label: "Spanish" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "nl", label: "Dutch" },
  { code: "vi", label: "Vietnamese" },
] as const;

export type CallRecording = { recording: boolean; transcription: boolean; purpose: string; language: string };

/** The recording / transcription fields of an accept or connect request (none when off). */
export function recordingFields(record: CallRecording | null | undefined) {
  if (!record || (!record.recording && !record.transcription)) return {};
  const on = {
    status: "ENABLED",
    purpose: record.purpose.slice(0, 250),
    announcement_language: record.language,
  };
  return {
    ...(record.recording ? { recording: on } : {}),
    ...(record.transcription ? { transcription: on } : {}),
  };
}

export type CallTranscriptLine = {
  speaker: "business" | "customer";
  start: number;
  end: number;
  text: string;
};
export type CallTranscript = {
  text: string;
  language: string | null;
  durationSec: number | null;
  lines: CallTranscriptLine[];
};

/** WhatsApp's transcript file, trimmed to what Relay shows and summarises (no per-word timings). */
export function parseCallTranscript(raw: unknown): CallTranscript {
  const root = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const t = (root.transcript && typeof root.transcript === "object" ? root.transcript : root) as Record<
    string,
    unknown
  >;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
  const segments = Array.isArray(t.segments) ? (t.segments as Record<string, unknown>[]) : [];
  const lines = segments
    .map((s) => ({
      speaker:
        String(s.speaker ?? "").toLowerCase() === "business" || s.channel === 0
          ? ("business" as const)
          : ("customer" as const),
      start: num(s.start),
      end: num(s.end),
      text: String(s.text ?? "").trim(),
    }))
    .filter((l) => l.text);
  const text =
    typeof t.text === "string" && t.text.trim()
      ? t.text.trim()
      : lines.map((l) => `[${l.speaker === "business" ? "Business" : "Customer"}] ${l.text}`).join("\n");
  return {
    text,
    language: typeof t.language === "string" ? t.language : null,
    durationSec: t.duration !== undefined ? Math.round(num(t.duration)) : null,
    lines,
  };
}

type CallAction = "pre_accept" | "accept" | "reject" | "terminate";

async function callAction(
  graph: GraphClient,
  phoneNumberId: string,
  token: string,
  callId: string,
  action: CallAction,
  extra: Record<string, unknown> = {},
) {
  const res = await graph.request<{ success?: boolean }>(
    "POST",
    `${phoneNumberId}/calls`,
    token,
    { messaging_product: "whatsapp", call_id: callId, action, ...extra },
    { timeoutMs: 15_000 },
  );
  if (res.success === false)
    throw new GraphError(
      `Meta refused to ${action.replace("_", "-")} the call`,
      "permanent",
      200,
      undefined,
      undefined,
    );
}

/**
 * Answers a customer's call with the browser's SDP. Meta wants a pre-accept first (it connects faster
 * and nothing is clipped), then the accept with exactly the same SDP.
 */
export async function answerCall(
  graph: GraphClient,
  phoneNumberId: string,
  token: string,
  callId: string,
  sdp: string,
  ourCallId?: string,
  record?: CallRecording | null,
) {
  const session = { sdp_type: "answer", sdp };
  await callAction(graph, phoneNumberId, token, callId, "pre_accept", { session });
  await callAction(graph, phoneNumberId, token, callId, "accept", {
    session,
    ...(ourCallId ? { biz_opaque_callback_data: ourCallId } : {}),
    ...recordingFields(record),
  });
}

export const rejectCall = (graph: GraphClient, phoneNumberId: string, token: string, callId: string) =>
  callAction(graph, phoneNumberId, token, callId, "reject");

/** Ends a call. Meta wants this even when the audio already dropped, so the call is billed right. */
export const terminateCall = (graph: GraphClient, phoneNumberId: string, token: string, callId: string) =>
  callAction(graph, phoneNumberId, token, callId, "terminate");

/** Who a business call goes to: their phone, or their WhatsApp user id when we have no phone. */
export type CallRecipient = { phone: string | null; userId: string | null };

const recipientOf = (to: CallRecipient) =>
  to.phone ? { to: to.phone } : to.userId ? { recipient: to.userId } : null;

export type CallPermission = {
  /** none: never allowed (or expired); temporary: allowed for a while; permanent: allowed always. */
  status: "none" | "temporary" | "permanent";
  expiresAt: Date | null;
  canCall: boolean;
  canAsk: boolean;
  /** When the next call or request is possible, when a daily or weekly limit is reached. */
  callAgainAt: Date | null;
  askAgainAt: Date | null;
};

type PermissionAction = {
  action_name?: string;
  can_perform_action?: boolean;
  limits?: {
    time_period?: string;
    max_allowed?: number;
    current_usage?: number;
    limit_expiration_time?: number;
  }[];
};

/** Reads whether we may call this customer now, and whether we may ask them. */
export async function getCallPermission(
  graph: GraphClient,
  phoneNumberId: string,
  token: string,
  who: CallRecipient,
): Promise<CallPermission> {
  const params = new URLSearchParams(
    who.phone ? { user_wa_id: who.phone } : who.userId ? { recipient: who.userId } : {},
  );
  const res = await graph.request<{
    permission?: { status?: string; expiration_time?: number; expiration?: number };
    actions?: PermissionAction[];
  }>("GET", `${phoneNumberId}/call_permissions?${params}`, token);
  const raw = res.permission?.status;
  const status = raw === "temporary" || raw === "permanent" ? raw : "none";
  const expiry = res.permission?.expiration_time ?? res.permission?.expiration ?? null;
  const action = (name: string) => (res.actions ?? []).find((a) => a.action_name === name);
  const until = (a: PermissionAction | undefined) => {
    const t = Math.max(0, ...(a?.limits ?? []).map((l) => l.limit_expiration_time ?? 0));
    return t ? new Date(t * 1000) : null;
  };
  const call = action("start_call");
  const ask = action("send_call_permission_request");
  return {
    status,
    expiresAt: expiry ? new Date(expiry * 1000) : null,
    canCall: status !== "none" && call?.can_perform_action !== false,
    canAsk: ask?.can_perform_action ?? status === "none",
    callAgainAt: call?.can_perform_action === false ? until(call) : null,
    askAgainAt: ask?.can_perform_action === false ? until(ask) : null,
  };
}

/**
 * Calls a customer with the browser's SDP offer. Their answer arrives later in a connect webhook
 * (direction BUSINESS_INITIATED), once they pick up. Returns the provider's call id.
 */
export async function startCall(
  graph: GraphClient,
  phoneNumberId: string,
  token: string,
  call: { to: CallRecipient; sdp: string; ourCallId: string; record?: CallRecording | null },
): Promise<string> {
  const recipient = recipientOf(call.to);
  if (!recipient)
    throw new GraphError(
      "This customer has no WhatsApp number to call",
      "permanent",
      0,
      undefined,
      undefined,
    );
  const res = await graph.request<{ calls?: { id?: string }[] }>(
    "POST",
    `${phoneNumberId}/calls`,
    token,
    {
      messaging_product: "whatsapp",
      ...recipient,
      action: "connect",
      session: { sdp_type: "offer", sdp: call.sdp },
      biz_opaque_callback_data: call.ourCallId,
      ...recordingFields(call.record),
    },
    { timeoutMs: 15_000 },
  );
  const id = res.calls?.[0]?.id;
  if (!id) throw new GraphError("Meta didn't start the call", "permanent", 200, undefined, undefined);
  return id;
}

/** Meta's call errors in words a business understands; null when the code isn't a calling one. */
export function callErrorText(code: number | undefined): string | null {
  switch (code) {
    case 138006:
      return "They haven't allowed calls yet. Ask them first, or wait for them to call you.";
    case 138009:
      return "You've already asked them for call permission today (WhatsApp allows once a day, twice a week).";
    case 138017:
      return "They've already allowed calls from you.";
    case 138012:
      return "WhatsApp allows 100 connected calls a day to one person. Try again tomorrow.";
    case 138013:
      return "WhatsApp doesn't allow businesses in this country to call customers.";
    case 131044:
      return "WhatsApp needs a payment method on this account before you can make calls. Add one in WhatsApp Manager.";
    case 138000:
      return "Calls are switched off for this number. Turn on Take WhatsApp calls in Settings > Channels.";
    case 138015:
      return "WhatsApp only allows calls on numbers that can message at least 2,000 people a day.";
    case 138014:
      return "WhatsApp has paused calls on this number for a while because of low call quality.";
    case 138001:
      return "This person can't receive WhatsApp calls.";
    case 131030:
      return "This test number can only call numbers on its allowed list in Meta's API Setup.";
    default:
      return null;
  }
}
