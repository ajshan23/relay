import { requestRecordingPermissionsAsync } from "expo-audio";
import { NativeModules } from "react-native";
import { type Line, type LineState, NoMicrophone } from "./call-machine";

/*
 * The sound of a WhatsApp call: straight between this phone and WhatsApp, never through Relay. The native parts
 * (react-native-webrtc, react-native-incall-manager) are in the finished app but not in Expo Go, so they are only
 * loaded for a call. (line.web.ts stands in for it in `pnpm preview`.)
 */

/** Whether this copy of the app can carry a call. */
export const hasLine = () => !!NativeModules.WebRTCModule && !!NativeModules.InCallManager;

export async function openLine(onState: (state: LineState) => void): Promise<Line> {
  const allowed = await requestRecordingPermissionsAsync();
  if (!allowed.granted) throw new NoMicrophone();
  const [{ mediaDevices, RTCPeerConnection }, { default: sound }] = await Promise.all([
    import("react-native-webrtc"),
    import("react-native-incall-manager"),
  ]);
  const mic = await mediaDevices.getUserMedia({ audio: true, video: false });
  // At the ear like a phone call, with the screen off while it's there.
  sound.start({ media: "audio" });
  const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
  for (const track of mic.getTracks()) pc.addTrack(track, mic);
  pc.addEventListener("connectionstatechange", () => {
    if (pc.connectionState === "connected" || pc.connectionState === "failed") onState(pc.connectionState);
  });

  /** WhatsApp takes the ways to reach this phone only all at once, so they're found first. */
  const gathered = () =>
    new Promise<void>((resolve) => {
      const check = () => pc.iceGatheringState === "complete" && resolve();
      pc.addEventListener("icegatheringstatechange", check);
      setTimeout(resolve, 2_000);
      check();
    });
  async function mine() {
    await gathered();
    const sdp = pc.localDescription?.sdp;
    if (!sdp) throw new Error("This phone couldn't prepare the call.");
    return sdp;
  }
  return {
    offer: async () => {
      await pc.setLocalDescription(await pc.createOffer({}));
      return mine();
    },
    answer: async (sdp) => {
      await pc.setRemoteDescription({ type: "offer", sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      return mine();
    },
    accept: (sdp) => pc.setRemoteDescription({ type: "answer", sdp }),
    mute: (on) => {
      for (const t of mic.getAudioTracks()) t.enabled = !on;
    },
    speaker: (on) => sound.setForceSpeakerphoneOn(on),
    close: () => {
      pc.close();
      for (const t of mic.getTracks()) t.stop();
      mic.release();
      sound.stop();
    },
  };
}
