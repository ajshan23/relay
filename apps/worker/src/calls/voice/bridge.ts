import {
  MediaStreamTrack,
  type MediaStreamTrack as MediaTrack,
  RTCPeerConnection,
  type RTCRtpTransceiver,
  type RtpPacket,
} from "werift";

/*
 * The voice bridge: the server answers a WhatsApp call itself and connects it to OpenAI's Realtime
 * model, so the AI agent talks to the caller. Two WebRTC legs live in this process:
 *   - the WhatsApp leg answers the customer's offer (Meta's side is ICE-lite with a public address);
 *   - the OpenAI leg offers to POST /v1/realtime/calls and gets OpenAI's answer.
 * Opus RTP packets are passed between the legs as they are (no decoding), and the model's events
 * (transcripts, tool calls, usage) travel on the "oai-events" data channel of the OpenAI leg.
 */

export type BridgeLine = { speaker: "business" | "customer"; start: number; end: number; text: string };
export type RealtimeUsage = {
  audioIn: number;
  audioInCached: number;
  audioOut: number;
  textIn: number;
  textInCached: number;
  textOut: number;
};
export type BridgeEnd = "customer_hung_up" | "agent_ended" | "handoff" | "time_limit" | "failed" | "stopped";
export type ToolResult = { output: unknown; after?: "end" | "handoff" };

export type BridgeOptions = {
  /** The customer's SDP offer (WhatsApp connect webhook). */
  offerSdp: string;
  /** The server's public address, when it sits behind 1:1 NAT (EC2). */
  publicIp?: string;
  portRange?: [number, number];
  openaiKey: string;
  /** Realtime session config (model, instructions, voice, tools...). */
  session: Record<string, unknown>;
  /** Hands our answer to the customer's call (WhatsApp pre_accept + accept). */
  sendAnswer: (sdp: string) => Promise<void>;
  onTool?: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  onLine?: (line: BridgeLine) => void;
  /** Called once, after both legs are closed. */
  onEnd?: (r: { reason: BridgeEnd; lines: BridgeLine[]; usage: RealtimeUsage; seconds: number }) => void;
  maxMs?: number;
  log?: (msg: string) => void;
  /** Logs every model event type (spikes and drills). */
  debugEvents?: boolean;
  /**
   * WhatsApp plays a recording announcement to both sides first (the call is recorded). The agent waits
   * for it to finish, doesn't answer it, and leaves it out of the transcript.
   */
  announcement?: boolean;
  fetch?: typeof fetch;
};

export type Bridge = { stop: (reason?: BridgeEnd) => void; openaiCallId: string };

const OPENAI_CALLS = "https://api.openai.com/v1/realtime/calls";

/** Resolves once ICE gathering finished (candidates are in the SDP), or after maxMs. */
function gathered(pc: RTCPeerConnection, maxMs = 3000) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, maxMs);
    pc.iceGatheringStateChange.subscribe((s) => {
      if (s === "complete") {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

const opusPt = (t: RTCRtpTransceiver | undefined) =>
  t?.codecs.find((c) => c.mimeType.toLowerCase() === "audio/opus")?.payloadType;

/** WhatsApp's recording / transcription announcement, as the model's transcription hears it. */
export function isAnnouncement(text: string): boolean {
  return (
    /\b(recorded|transcribed|recording|transcription)\b/i.test(text) && /\b(call|audio|purpose)\b/i.test(text)
  );
}

export async function startBridge(o: BridgeOptions): Promise<Bridge> {
  const log = o.log ?? (() => {});
  const doFetch = o.fetch ?? fetch;
  const started = Date.now();
  const lines: BridgeLine[] = [];
  const usage: RealtimeUsage = {
    audioIn: 0,
    audioInCached: 0,
    audioOut: 0,
    textIn: 0,
    textInCached: 0,
    textOut: 0,
  };
  const seconds = () => (Date.now() - started) / 1000;
  const ice = {
    iceUseIpv4: true,
    iceUseIpv6: false,
    iceUseTcp: false,
    iceServers: [],
    iceUseDefaultStunServer: false,
    ...(o.publicIp ? { iceAdditionalHostAddresses: [o.publicIp] } : {}),
    ...(o.portRange ? { icePortRange: o.portRange } : {}),
  };

  // ---- Audio both ways, as it comes (Opus only; DTMF and anything else is dropped).
  const counts: Record<string, { got: number; sent: number; pts: Set<number> }> = {};
  const forward = (
    name: string,
    from: MediaTrack,
    to: MediaStreamTrack,
    fromPt: () => number | undefined,
    toPt: () => number | undefined,
    toSsrc: () => number | undefined,
  ) => {
    const c = { got: 0, sent: 0, pts: new Set<number>() };
    counts[name] = c;
    log(`${name}: track up`);
    from.onReceiveRtp.subscribe((rtp: RtpPacket) => {
      c.got++;
      c.pts.add(rtp.header.payloadType);
      const pt = fromPt();
      if (pt !== undefined && rtp.header.payloadType !== pt) return;
      const out = rtp.clone();
      const target = toPt();
      if (target !== undefined) out.header.payloadType = target;
      // The other side only accepts the stream it was told about in the SDP.
      const ssrc = toSsrc();
      if (ssrc !== undefined) out.header.ssrc = ssrc;
      to.writeRtp(out);
      c.sent++;
    });
  };
  const stats = setInterval(
    () =>
      o.debugEvents &&
      log(
        Object.entries(counts)
          .map(([k, v]) => `${k} got ${v.got} sent ${v.sent} pts ${[...v.pts].join(",")}`)
          .join(" | ") || "no tracks yet",
      ),
    5_000,
  );

  // Tracks are announced while the remote description is applied, so listen before that.
  let waT: RTCRtpTransceiver | undefined;
  let aiT: RTCRtpTransceiver | undefined;
  const toCustomer = new MediaStreamTrack({ kind: "audio" });
  const toModel = new MediaStreamTrack({ kind: "audio" });

  // ---- WhatsApp leg: answer the customer's offer.
  const wa = new RTCPeerConnection(ice);
  wa.onTrack.subscribe((track) =>
    forward(
      "customer→ai",
      track,
      toModel,
      () => opusPt(waT),
      () => opusPt(aiT),
      () => aiT?.sender.ssrc,
    ),
  );
  await wa.setRemoteDescription({ type: "offer", sdp: o.offerSdp });
  waT = wa.getTransceivers().find((t) => t.kind === "audio");
  if (!waT) throw new Error("The call's offer has no audio");
  waT.setDirection("sendrecv");
  await waT.sender.replaceTrack(toCustomer);

  // ---- OpenAI leg: offer to the Realtime API.
  const ai = new RTCPeerConnection(ice);
  ai.onTrack.subscribe((track) =>
    forward(
      "ai→customer",
      track,
      toCustomer,
      () => opusPt(aiT),
      () => opusPt(waT),
      () => waT?.sender.ssrc,
    ),
  );
  aiT = ai.addTransceiver(toModel, { direction: "sendrecv" });
  const events = ai.createDataChannel("oai-events");
  await ai.setLocalDescription(await ai.createOffer());
  await gathered(ai);
  // While WhatsApp's announcement plays, the model listens but doesn't answer on its own.
  const turnDetection = ((o.session.audio as Record<string, Record<string, unknown>> | undefined)?.input
    ?.turn_detection ?? null) as Record<string, unknown> | null;
  const session =
    o.announcement && turnDetection
      ? {
          ...o.session,
          audio: {
            ...(o.session.audio as Record<string, unknown>),
            input: {
              ...((o.session.audio as Record<string, Record<string, unknown>>).input ?? {}),
              turn_detection: { ...turnDetection, create_response: false, interrupt_response: false },
            },
          },
        }
      : o.session;
  const form = new FormData();
  form.set("sdp", ai.localDescription?.sdp ?? "");
  form.set("session", JSON.stringify(session));
  const res = await doFetch(OPENAI_CALLS, {
    method: "POST",
    headers: { authorization: `Bearer ${o.openaiKey}` },
    body: form,
  });
  if (!res.ok) {
    wa.close();
    ai.close();
    throw new Error(`OpenAI Realtime refused the call (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  const openaiCallId = res.headers.get("location")?.split("/").pop() ?? "";
  await ai.setRemoteDescription({ type: "answer", sdp: await res.text() });

  // ---- Our answer to the customer (gathered candidates included: WhatsApp takes no trickle ICE).
  await wa.setLocalDescription(await wa.createAnswer());
  await gathered(wa);
  const answer = wa.localDescription?.sdp;
  if (!answer) throw new Error("Couldn't prepare the call's answer");

  let ended = false;
  let waitingForAnnouncement = !!o.announcement;
  let fallback: ReturnType<typeof setTimeout> | undefined;
  const stop = (reason: BridgeEnd = "stopped") => {
    if (ended) return;
    ended = true;
    clearTimeout(limit);
    clearTimeout(fallback);
    clearInterval(stats);
    try {
      events.close();
    } catch {}
    ai.close();
    wa.close();
    log(`bridge ended (${reason}) after ${Math.round(seconds())} s`);
    o.onEnd?.({ reason, lines, usage, seconds: seconds() });
  };
  const limit = setTimeout(() => stop("time_limit"), o.maxMs ?? 10 * 60_000);
  for (const pc of [wa, ai])
    pc.connectionStateChange.subscribe((s) => {
      log(`${pc === wa ? "whatsapp" : "openai"} leg ${s}`);
      if (s === "failed" || s === "closed") stop(s === "failed" ? "failed" : "stopped");
    });

  // ---- The model's events: transcripts, tools, usage.
  const send = (event: Record<string, unknown>) => {
    if (!ended && events.readyState === "open") events.send(JSON.stringify(event));
  };
  events.onMessage.subscribe(async (data) => {
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(String(data));
    } catch {
      return;
    }
    const type = String(e.type ?? "");
    if (
      o.debugEvents &&
      !type.startsWith("response.output_audio_transcript.delta") &&
      !type.includes(".delta")
    )
      log(`event ${type}`);
    if (
      type === "conversation.item.input_audio_transcription.completed" &&
      typeof e.transcript === "string"
    ) {
      const text = e.transcript.trim();
      // WhatsApp's "this call will be recorded" message: not the caller. Out of the conversation and
      // the transcript; the agent greets once it has played.
      if (o.announcement && isAnnouncement(text)) {
        if (typeof e.item_id === "string") send({ type: "conversation.item.delete", item_id: e.item_id });
        if (waitingForAnnouncement) greet();
        return;
      }
      if (text) {
        const line: BridgeLine = { speaker: "customer", start: seconds(), end: seconds(), text };
        lines.push(line);
        o.onLine?.(line);
      }
    } else if (type === "response.output_audio_transcript.done" && typeof e.transcript === "string") {
      const text = e.transcript.trim();
      if (text) {
        const line: BridgeLine = { speaker: "business", start: seconds(), end: seconds(), text };
        lines.push(line);
        o.onLine?.(line);
      }
    } else if (type === "response.done") {
      const u = ((e.response as Record<string, unknown> | undefined)?.usage ?? {}) as Record<string, unknown>;
      const inD = (u.input_token_details ?? {}) as Record<string, number | Record<string, number>>;
      const cached = (inD.cached_tokens_details ?? {}) as Record<string, number>;
      const outD = (u.output_token_details ?? {}) as Record<string, number>;
      usage.audioIn += Number(inD.audio_tokens ?? 0);
      usage.textIn += Number(inD.text_tokens ?? 0);
      usage.audioInCached += Number(cached.audio_tokens ?? 0);
      usage.textInCached += Number(cached.text_tokens ?? 0);
      usage.audioOut += Number(outD.audio_tokens ?? 0);
      usage.textOut += Number(outD.text_tokens ?? 0);
    } else if (type === "response.function_call_arguments.done") {
      const name = String(e.name ?? "");
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(String(e.arguments ?? "{}"));
      } catch {}
      const result: ToolResult = o.onTool
        ? await o.onTool(name, args).catch((err: Error) => ({ output: { error: err.message } }))
        : { output: { error: "no tools" } };
      send({
        type: "conversation.item.create",
        item: { type: "function_call_output", call_id: e.call_id, output: JSON.stringify(result.output) },
      });
      if (result.after) {
        // Let the model say its goodbye first, then hang up.
        send({ type: "response.create" });
        setTimeout(() => stop(result.after === "handoff" ? "handoff" : "agent_ended"), 6_000);
      } else send({ type: "response.create" });
    } else if (type === "error") {
      log(`openai error: ${JSON.stringify(e.error ?? e).slice(0, 300)}`);
    }
  });
  // The agent speaks first, like answering a phone (after WhatsApp's announcement, when there is one).
  const greet = () => {
    clearTimeout(fallback);
    if (waitingForAnnouncement && turnDetection)
      send({
        type: "session.update",
        session: {
          type: "realtime",
          audio: {
            input: { turn_detection: { ...turnDetection, create_response: true, interrupt_response: true } },
          },
        },
      });
    waitingForAnnouncement = false;
    send({ type: "response.create" });
  };
  events.stateChange.subscribe((s) => {
    if (s !== "open") return;
    if (!waitingForAnnouncement) greet();
    // The announcement takes a few seconds; never wait longer than this for it.
    else fallback = setTimeout(greet, 12_000);
  });

  await o.sendAnswer(answer);
  log(`bridge up: openai call ${openaiCallId}`);
  return { stop, openaiCallId };
}
