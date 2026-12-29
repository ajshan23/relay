/*
 * A short, soft two-note chime made in the browser (no sound file). Browsers keep a page silent until
 * somebody clicks in it, so the audio is prepared on the first click or key press.
 */

let audio: AudioContext | null = null;

export function prepareSound() {
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
  } catch {
    // No audio on this device: notifications stay silent.
  }
}

let last = 0;

/** False when it couldn't play: nobody has clicked in this tab yet. */
export function chime(): boolean {
  if (audio?.state !== "running") return false;
  // Several chats at once are one sound.
  if (Date.now() - last < 2_000) return true;
  last = Date.now();
  const now = audio.currentTime;
  for (const [start, freq] of [
    [0, 784],
    [0.13, 1047],
  ] as const) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, now + start);
    gain.gain.linearRampToValueAtTime(0.1, now + start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + start + 0.35);
    osc.connect(gain).connect(audio.destination);
    osc.start(now + start);
    osc.stop(now + start + 0.4);
  }
  return true;
}
