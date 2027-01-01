import { type AudioPlayer, createAudioPlayer, setAudioModeAsync } from "expo-audio";
import { Platform, Vibration } from "react-native";

/** Rings while somebody calls and Relay is open. The silent switch of the phone counts: then it only shakes. */
let player: AudioPlayer | null = null;

export function startRinging() {
  if (player) return;
  const p = createAudioPlayer(require("../../assets/ring.wav"));
  player = p;
  p.loop = true;
  void setAudioModeAsync({ playsInSilentMode: false, allowsRecording: false })
    .catch(() => undefined)
    .then(() => player === p && p.play());
  if (Platform.OS !== "web") Vibration.vibrate([0, 700, 1800], true);
}

export function stopRinging() {
  player?.pause();
  player?.remove();
  player = null;
  if (Platform.OS !== "web") Vibration.cancel();
}
