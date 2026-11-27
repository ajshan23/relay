"use client";

import { Icon } from "@relay/ui/components/icon";
import { notify } from "@relay/ui/components/toast";
import { Button } from "@relay/ui/ui/button";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/utils";

/*
 * WhatsApp voice calls in the browser. A customer's call rings here for everyone who can reply in
 * that chat (live.tsx forwards "call.updated" events as a "relay:call" window event). Answering makes
 * a WebRTC answer to the customer's offer and hands it to the API, which passes it to WhatsApp; the
 * audio then flows straight between this browser and WhatsApp. One call at a time per browser.
 */

export type CallInfo = {
  id: string;
  conversationId: string;
  channelId: string;
  status: string;
  ringingAt: string;
  answeredAt: string | null;
  contactName: string;
  contactPhone: string | null;
  channelName: string | null;
  direction?: "inbound" | "outbound";
  offerSdp?: string | null;
  /** A call we placed: the customer's answer once they picked up. */
  answerSdp?: string | null;
};

type CallEvent = {
  callId: string;
  conversationId: string;
  status: string;
  direction?: "inbound" | "outbound";
};

/** The event live.tsx sends when a call changes. */
export const CALL_EVENT = "relay:call";

/** Sent by the chat's Call button: call this chat's customer. */
export const CALL_START_EVENT = "relay:call-start";
export type CallStart = { conversationId: string; contactName: string };

const RING_MS = 60_000;
const OVER = new Set(["ended", "missed", "rejected", "failed"]);

/** Waits until the browser has gathered its connection candidates (WhatsApp takes no trickle ICE). */
function gathered(pc: RTCPeerConnection, maxMs: number) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    const timer = setTimeout(done, maxMs);
    pc.addEventListener("icegatheringstatechange", check);
  });
}

/** A soft two-tone ring, made in the browser (no sound file). Browsers may block it until a click. */
function useRingTone(on: boolean) {
  useEffect(() => {
    if (!on) return;
    let ctx: AudioContext | null = null;
    try {
      ctx = new AudioContext();
    } catch {
      return;
    }
    const audio = ctx;
    const ring = () => {
      if (audio.state === "suspended") void audio.resume().catch(() => {});
      const now = audio.currentTime;
      for (const [start, freq] of [
        [0, 880],
        [0.18, 660],
        [0.6, 880],
        [0.78, 660],
      ] as const) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0, now + start);
        gain.gain.linearRampToValueAtTime(0.12, now + start + 0.02);
        gain.gain.linearRampToValueAtTime(0, now + start + 0.16);
        osc.connect(gain).connect(audio.destination);
        osc.start(now + start);
        osc.stop(now + start + 0.18);
      }
    };
    ring();
    const timer = setInterval(ring, 2_500);
    return () => {
      clearInterval(timer);
      void audio.close().catch(() => {});
    };
  }, [on]);
}

/** While a call rings and the tab is in the background, the tab title says so. */
function useTitleFlash(text: string | null) {
  useEffect(() => {
    if (!text) return;
    const original = document.title;
    let flip = false;
    const timer = setInterval(() => {
      flip = !flip;
      document.title = flip && document.hidden ? text : original;
    }, 1_000);
    return () => {
      clearInterval(timer);
      document.title = original;
    };
  }, [text]);
}

const duration = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;

type Live = {
  call: CallInfo;
  pc: RTCPeerConnection;
  mic: MediaStream;
  startedAt: number;
  muted: boolean;
  /** calling/ringing: a call we placed, waiting for them to pick up. */
  state: "calling" | "ringing" | "connecting" | "talking";
  outbound: boolean;
  /** A call we placed: their answer was applied (once). */
  answered?: boolean;
};

export function Calls() {
  const router = useRouter();
  const [ringing, setRinging] = useState<CallInfo[]>([]);
  const [live, setLive] = useState<Live | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const liveRef = useRef<Live | null>(null);
  const dismissed = useRef(new Set<string>());
  /** The newest handlers, for listeners added once. */
  const latest = useRef<{
    call: (s: CallStart) => Promise<void>;
    outboundChanged: (e: CallEvent) => Promise<void>;
  }>({
    call: async () => {},
    outboundChanged: async () => {},
  });
  const audio = useRef<HTMLAudioElement | null>(null);
  liveRef.current = live;

  const teardown = useCallback(() => {
    const current = liveRef.current;
    if (!current) return;
    current.pc.close();
    for (const t of current.mic.getTracks()) t.stop();
    if (audio.current) audio.current.srcObject = null;
    liveRef.current = null;
    setLive(null);
  }, []);

  const addRinging = useCallback(async (id: string) => {
    if (dismissed.current.has(id)) return;
    try {
      const { call } = await api<{ call: CallInfo }>(`/calls/${id}`);
      if (call.status !== "ringing" || call.direction === "outbound") return;
      setRinging((list) => (list.some((c) => c.id === id) ? list : [...list, call]));
    } catch {
      // Not ours to answer (or gone): nothing rings.
    }
  }, []);

  // Calls already ringing when the page loads (a reload, a new tab).
  useEffect(() => {
    api<{ calls: CallInfo[] }>("/calls/live")
      .then(({ calls }) => {
        for (const c of calls) if (c.status === "ringing") void addRinging(c.id);
      })
      .catch(() => {});
  }, [addRinging]);

  // Live changes from the event stream.
  useEffect(() => {
    const onCall = (e: Event) => {
      const ev = (e as CustomEvent<CallEvent>).detail;
      if (ev.direction === "outbound") {
        void latest.current.outboundChanged(ev);
        return;
      }
      if (ev.status === "ringing") {
        void addRinging(ev.callId);
        return;
      }
      setRinging((list) => list.filter((c) => c.id !== ev.callId));
      const current = liveRef.current;
      if (current?.call.id === ev.callId && OVER.has(ev.status)) {
        teardown();
        notify.info(ev.status === "failed" ? "The call dropped" : "Call ended");
      }
    };
    window.addEventListener(CALL_EVENT, onCall);
    return () => window.removeEventListener(CALL_EVENT, onCall);
  }, [addRinging, teardown]);

  // The chat's Call button.
  useEffect(() => {
    const onStart = (e: Event) => void latest.current.call((e as CustomEvent<CallStart>).detail);
    window.addEventListener(CALL_START_EVENT, onStart);
    return () => window.removeEventListener(CALL_START_EVENT, onStart);
  }, []);

  // A ringing call stops ringing here after a minute, even if the end never reaches us.
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      setRinging((list) => {
        const fresh = list.filter((c) => Date.now() - new Date(c.ringingAt).getTime() < RING_MS);
        return fresh.length === list.length ? list : fresh;
      });
    }, 1_000);
    return () => clearInterval(timer);
  }, []);

  // Closing the tab mid-call asks first (the call would drop).
  useEffect(() => {
    if (!live) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [live]);

  const ringingNow = live ? [] : ringing;
  useRingTone(ringingNow.length > 0);
  useTitleFlash(ringingNow[0] ? `📞 ${ringingNow[0].contactName} is calling` : null);

  const answer = async (call: CallInfo) => {
    if (liveRef.current) {
      notify.error("You're already on a call");
      return;
    }
    setBusy(call.id);
    let mic: MediaStream | null = null;
    let pc: RTCPeerConnection | null = null;
    try {
      const { call: fresh } = await api<{ call: CallInfo }>(`/calls/${call.id}`);
      if (fresh.status !== "ringing" || !fresh.offerSdp) throw new Error("This call is no longer ringing.");
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't use a microphone.");
      try {
        mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      } catch {
        notify.error("Microphone not available", {
          description: "Allow microphone access for this site and try again.",
        });
        return;
      }
      pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      for (const track of mic.getTracks()) pc.addTrack(track, mic);
      pc.ontrack = (e) => {
        if (audio.current) {
          audio.current.srcObject = e.streams[0] ?? new MediaStream([e.track]);
          void audio.current.play().catch(() => {});
        }
      };
      await pc.setRemoteDescription({ type: "offer", sdp: fresh.offerSdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await gathered(pc, 2_000);
      const sdp = pc.localDescription?.sdp;
      if (!sdp) throw new Error("The browser couldn't prepare the call.");

      const current: Live = {
        call: fresh,
        pc,
        mic,
        startedAt: Date.now(),
        muted: false,
        state: "connecting",
        outbound: false,
      };
      liveRef.current = current;
      setLive(current);
      setRinging((list) => list.filter((c) => c.id !== call.id));
      const peer = pc;
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "connected")
          setLive((l) => (l && l.pc === peer ? { ...l, state: "talking", startedAt: Date.now() } : l));
        if (peer.connectionState === "failed") {
          notify.error("The call's connection failed");
          void hangup();
        }
      };
      await api(`/calls/${call.id}/answer`, { method: "POST", json: { sdp } });
    } catch (err) {
      if (liveRef.current?.call.id === call.id) teardown();
      else {
        pc?.close();
        for (const t of mic?.getTracks() ?? []) t.stop();
      }
      setRinging((list) => list.filter((c) => c.id !== call.id));
      notify.error(
        err instanceof ApiError || err instanceof Error ? err.message : "Couldn't answer the call",
      );
    } finally {
      setBusy(null);
    }
  };

  /** Opens the microphone and a connection, with the audio playing as soon as it arrives. */
  const openLine = async () => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser can't use a microphone.");
    let mic: MediaStream;
    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      throw new Error("Microphone not available. Allow microphone access for this site and try again.");
    }
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    for (const track of mic.getTracks()) pc.addTrack(track, mic);
    pc.ontrack = (e) => {
      if (audio.current) {
        audio.current.srcObject = e.streams[0] ?? new MediaStream([e.track]);
        void audio.current.play().catch(() => {});
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected")
        setLive((l) => (l && l.pc === pc ? { ...l, state: "talking", startedAt: Date.now() } : l));
      if (pc.connectionState === "failed" && liveRef.current?.pc === pc) {
        notify.error("The call's connection failed");
        void hangup();
      }
    };
    return { mic, pc };
  };

  /** Calls a chat's customer: our offer goes to WhatsApp, their answer comes back when they pick up. */
  const call = async ({ conversationId, contactName }: CallStart) => {
    if (liveRef.current) {
      notify.error("You're already on a call");
      return;
    }
    let line: Awaited<ReturnType<typeof openLine>> | null = null;
    try {
      line = await openLine();
      const placeholder: CallInfo = {
        id: "",
        conversationId,
        channelId: "",
        status: "ringing",
        ringingAt: new Date().toISOString(),
        answeredAt: null,
        contactName,
        contactPhone: null,
        channelName: null,
        direction: "outbound",
      };
      const current: Live = {
        call: placeholder,
        ...line,
        startedAt: Date.now(),
        muted: false,
        state: "calling",
        outbound: true,
      };
      liveRef.current = current;
      setLive(current);
      await line.pc.setLocalDescription(await line.pc.createOffer());
      await gathered(line.pc, 2_000);
      const sdp = line.pc.localDescription?.sdp;
      if (!sdp) throw new Error("The browser couldn't prepare the call.");
      const { call: placed } = await api<{ call: CallInfo }>("/calls", {
        method: "POST",
        json: { conversationId, sdp },
      });
      if (liveRef.current?.pc !== line.pc) {
        // Hung up while it was being placed.
        await api(`/calls/${placed.id}/hangup`, { method: "POST" }).catch(() => {});
        return;
      }
      setLive((l) => (l && l.pc === line?.pc ? { ...l, call: { ...placed, contactName } } : l));
      liveRef.current = { ...liveRef.current, call: { ...placed, contactName } };
    } catch (err) {
      if (line && liveRef.current?.pc === line.pc) teardown();
      else if (line) {
        line.pc.close();
        for (const t of line.mic.getTracks()) t.stop();
      }
      notify.error("Couldn't call", {
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  /** A call we placed changed: their phone rings, they picked up (apply their answer), or it ended. */
  const outboundChanged = async (ev: CallEvent) => {
    const current = liveRef.current;
    if (!current?.outbound || current.call.id !== ev.callId) return;
    if (ev.status === "ringing") {
      setLive((l) => (l && l.pc === current.pc && l.state === "calling" ? { ...l, state: "ringing" } : l));
      return;
    }
    if (ev.status === "active" && !current.answered) {
      liveRef.current = { ...current, answered: true };
      setLive((l) => (l && l.pc === current.pc ? { ...l, answered: true, state: "connecting" } : l));
      try {
        const { call: fresh } = await api<{ call: CallInfo }>(`/calls/${ev.callId}`);
        if (!fresh.answerSdp) throw new Error("WhatsApp sent no connection details.");
        await current.pc.setRemoteDescription({ type: "answer", sdp: fresh.answerSdp });
      } catch (err) {
        notify.error("Couldn't connect the call", {
          description: err instanceof Error ? err.message : undefined,
        });
        void hangup();
      }
      return;
    }
    if (OVER.has(ev.status)) {
      teardown();
      const words: Record<string, string> = {
        missed: `${current.call.contactName} didn't answer`,
        rejected: `${current.call.contactName} declined the call`,
        failed: "The call didn't go through",
        ended: "Call ended",
      };
      notify.info(words[ev.status] ?? "Call ended");
    }
  };

  latest.current = { call, outboundChanged };

  const decline = async (call: CallInfo) => {
    setRinging((list) => list.filter((c) => c.id !== call.id));
    dismissed.current.add(call.id);
    await api(`/calls/${call.id}/decline`, { method: "POST" }).catch(() => {});
  };

  /** Stops the ringing here only; the call keeps ringing for the rest of the team. */
  const ignore = (call: CallInfo) => {
    dismissed.current.add(call.id);
    setRinging((list) => list.filter((c) => c.id !== call.id));
  };

  const hangup = async () => {
    const current = liveRef.current;
    if (!current) return;
    teardown();
    if (current.call.id) await api(`/calls/${current.call.id}/hangup`, { method: "POST" }).catch(() => {});
  };

  const toggleMute = () => {
    const current = liveRef.current;
    if (!current) return;
    const muted = !current.muted;
    for (const t of current.mic.getAudioTracks()) t.enabled = !muted;
    setLive({ ...current, muted });
  };

  const top = ringingNow[0];
  return (
    <>
      {/* biome-ignore lint/a11y/useMediaCaption: a live phone call has no captions */}
      <audio ref={audio} autoPlay className="hidden" />
      {top ? (
        <div
          role="alertdialog"
          aria-label={`Incoming WhatsApp call from ${top.contactName}`}
          className="fixed right-4 bottom-4 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-xl border bg-popover p-4 text-popover-foreground shadow-2xl"
        >
          <div className="flex items-start gap-3">
            <span className="relative flex size-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
              <span className="absolute inset-0 animate-ping rounded-full bg-emerald-500/20" />
              <Icon name="phoneIncoming" size="md" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs text-muted-foreground">Incoming WhatsApp call</p>
              <p className="truncate font-medium">{top.contactName}</p>
              <p className="truncate text-xs text-muted-foreground">
                {[
                  top.contactPhone && top.contactPhone !== top.contactName ? `+${top.contactPhone}` : null,
                  top.channelName && `on ${top.channelName}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <button
              type="button"
              aria-label="Stop ringing for me"
              onClick={() => ignore(top)}
              className="inline-flex size-6 items-center justify-center rounded text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <Icon name="close" size="xs" />
            </button>
          </div>
          <div className="mt-3 flex gap-2">
            <Button
              variant="outline"
              className="flex-1 text-destructive"
              disabled={busy === top.id}
              onClick={() => void decline(top)}
            >
              <Icon name="phoneOff" size="sm" /> Decline
            </Button>
            <Button
              className="flex-1 bg-emerald-600 text-white hover:bg-emerald-600/90"
              disabled={busy === top.id}
              onClick={() => void answer(top)}
            >
              <Icon
                name={busy === top.id ? "loading" : "phone"}
                size="sm"
                className={cn(busy === top.id && "animate-spin")}
              />
              {busy === top.id ? "Connecting…" : "Answer"}
            </Button>
          </div>
          {ringingNow.length > 1 ? (
            <p className="mt-2 text-center text-xs text-muted-foreground">
              {ringingNow.length - 1} more {ringingNow.length === 2 ? "call" : "calls"} waiting
            </p>
          ) : null}
        </div>
      ) : null}
      {live ? (
        <section
          aria-label={`Call with ${live.call.contactName}`}
          className="fixed bottom-4 left-1/2 z-50 flex w-[min(30rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-3 rounded-full border bg-popover py-2 pr-2 pl-4 text-popover-foreground shadow-2xl"
        >
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              live.state === "talking" ? "bg-emerald-500" : "animate-pulse bg-amber-500",
            )}
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{live.call.contactName}</p>
            <p className="text-xs text-muted-foreground tabular-nums">
              {live.state === "talking"
                ? duration(Math.max(0, Math.floor((now - live.startedAt) / 1000)))
                : live.state === "calling"
                  ? "Calling…"
                  : live.state === "ringing"
                    ? "Ringing…"
                    : "Connecting…"}
              {live.muted ? " · muted" : ""}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            // A client-side move: a full page load would drop the call.
            onClick={() => router.push(`/conversations?c=${encodeURIComponent(live.call.conversationId)}`)}
          >
            Open chat
          </Button>
          <Button
            variant={live.muted ? "secondary" : "ghost"}
            size="icon"
            aria-label={live.muted ? "Unmute" : "Mute"}
            aria-pressed={live.muted}
            onClick={toggleMute}
          >
            <Icon name={live.muted ? "micOff" : "mic"} size="sm" />
          </Button>
          <Button
            size="icon"
            aria-label="Hang up"
            className="rounded-full bg-destructive text-white hover:bg-destructive/90"
            onClick={() => void hangup()}
          >
            <Icon name="phoneOff" size="sm" />
          </Button>
        </section>
      ) : null}
    </>
  );
}
