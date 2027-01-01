import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from "expo-audio";
import { useSyncExternalStore } from "react";
import { onCall } from "./calls";
import { localFile } from "./files";

/*
 * Plays voice messages, one at a time: starting another stops the first. Kept outside the screens, so scrolling
 * a message away doesn't stop it.
 */

export type Playing = {
  id: string;
  state: "loading" | "playing" | "paused";
  /** Seconds. */
  at: number;
  length: number;
};

let now: Playing | null = null;
let rate = 1;
let player: AudioPlayer | null = null;
const listeners = new Set<() => void>();

function set(next: Playing | null) {
  now = next;
  for (const l of listeners) l();
}

function thePlayer(): AudioPlayer {
  if (player) return player;
  const p = createAudioPlayer(null, { updateInterval: 200 });
  p.addListener("playbackStatusUpdate", (s) => {
    if (!now || now.state === "loading") return;
    if (s.didJustFinish) {
      void p.seekTo(0);
      p.pause();
      set({ ...now, state: "paused", at: 0 });
    } else
      set({
        ...now,
        state: s.playing ? "playing" : "paused",
        at: s.currentTime,
        length: s.duration || now.length,
      });
  });
  player = p;
  return p;
}

/** Plays a message, or pauses and goes on when it's the one that plays. */
export async function toggleVoice(id: string, path: string): Promise<void> {
  if (onCall()) throw new Error("You're on a call. Listen to it afterwards.");
  const p = thePlayer();
  if (now?.id === id && now.state !== "loading") {
    if (now.state === "playing") p.pause();
    else p.play();
    set({ ...now, state: now.state === "playing" ? "paused" : "playing" });
    return;
  }
  p.pause();
  set({ id, state: "loading", at: 0, length: 0 });
  try {
    // Also with the phone on silent: they pressed play.
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
    // Any phone plays the server's copy; the original is WhatsApp's own format.
    const uri = await localFile(`${path}?play=1`, "voice.m4a");
    // Another one was started, or the chat was left, while it loaded.
    if (now?.id !== id) return;
    p.replace({ uri });
    p.setPlaybackRate(rate);
    p.play();
    set({ id, state: "playing", at: 0, length: p.duration || 0 });
  } catch (err) {
    if (now?.id === id) set(null);
    throw err;
  }
}

/** Goes to a place in the message that plays: 0 is its start, 1 its end. */
export function seekVoice(id: string, part: number) {
  if (now?.id !== id || !now.length) return;
  const at = Math.max(0, Math.min(1, part)) * now.length;
  void thePlayer().seekTo(at);
  set({ ...now, at });
}

/** 1×, 1.5×, 2× and back, for this message and the next ones. */
export function nextVoiceRate() {
  rate = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
  thePlayer().setPlaybackRate(rate);
  if (now) set({ ...now });
}

export function stopVoice() {
  player?.pause();
  set(null);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** How a message plays right now; null when it doesn't. */
export const useVoice = (id: string) => useSyncExternalStore(subscribe, () => (now?.id === id ? now : null));
export const voiceRate = () => rate;
