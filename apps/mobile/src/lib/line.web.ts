import { type Line, type LineState, NoMicrophone } from "./call-machine";

/** `pnpm preview` only: a browser carries a call by itself, as on the website. */
export const hasLine = () => window.localStorage.getItem("relay.preview.noline") !== "1";

export async function openLine(onState: (state: LineState) => void): Promise<Line> {
  const mic = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
    throw new NoMicrophone();
  });
  const pc = new RTCPeerConnection();
  const out = new Audio();
  for (const track of mic.getTracks()) pc.addTrack(track, mic);
  pc.ontrack = (e) => {
    out.srcObject = e.streams[0] ?? new MediaStream([e.track]);
    void out.play().catch(() => undefined);
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected" || pc.connectionState === "failed") onState(pc.connectionState);
  };
  const mine = async () => {
    await new Promise<void>((resolve) => {
      const check = () => pc.iceGatheringState === "complete" && resolve();
      pc.onicegatheringstatechange = check;
      setTimeout(resolve, 2_000);
      check();
    });
    return pc.localDescription?.sdp ?? "";
  };
  return {
    offer: async () => {
      await pc.setLocalDescription(await pc.createOffer());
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
    speaker: () => undefined,
    close: () => {
      pc.close();
      for (const t of mic.getTracks()) t.stop();
      out.srcObject = null;
    },
  };
}
