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

/** Switches calling on or off for a number. Only the status is sent, so other call settings stay. */
export async function setCalling(graph: GraphClient, phoneNumberId: string, token: string, enabled: boolean) {
  const res = await graph.request<{ success?: boolean }>("POST", `${phoneNumberId}/settings`, token, {
    calling: { status: enabled ? "ENABLED" : "DISABLED" },
  });
  if (res.success === false)
    throw new GraphError("Meta did not change the calling setting", "permanent", 200, undefined, undefined);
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
) {
  const session = { sdp_type: "answer", sdp };
  await callAction(graph, phoneNumberId, token, callId, "pre_accept", { session });
  await callAction(graph, phoneNumberId, token, callId, "accept", {
    session,
    ...(ourCallId ? { biz_opaque_callback_data: ourCallId } : {}),
  });
}

export const rejectCall = (graph: GraphClient, phoneNumberId: string, token: string, callId: string) =>
  callAction(graph, phoneNumberId, token, callId, "reject");

/** Ends a call. Meta wants this even when the audio already dropped, so the call is billed right. */
export const terminateCall = (graph: GraphClient, phoneNumberId: string, token: string, callId: string) =>
  callAction(graph, phoneNumberId, token, callId, "terminate");
