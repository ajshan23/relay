/*
 * Mira's pictures, made from the Blender model by apps/worker/scripts/mira/ (see its README). Per gesture: a
 * sheet with all 48 frames, and one pose for where she stands still.
 */

import curious from "./curious.webp";
import curiousStill from "./curious-still.webp";
import dance from "./dance.webp";
import danceStill from "./dance-still.webp";
import excited from "./excited.webp";
import excitedStill from "./excited-still.webp";
import happy from "./happy.webp";
import happyStill from "./happy-still.webp";
import idle from "./idle.webp";
import idleStill from "./idle-still.webp";
import listening from "./listening.webp";
import listeningStill from "./listening-still.webp";
import present from "./present.webp";
import presentStill from "./present-still.webp";
import proud from "./proud.webp";
import proudStill from "./proud-still.webp";
import sleep from "./sleep.webp";
import sleepStill from "./sleep-still.webp";
import surprised from "./surprised.webp";
import surprisedStill from "./surprised-still.webp";
import talking from "./talking.webp";
import talkingStill from "./talking-still.webp";
import thinking from "./thinking.webp";
import thinkingStill from "./thinking-still.webp";
import wave from "./wave.webp";
import waveStill from "./wave-still.webp";
import wink from "./wink.webp";
import winkStill from "./wink-still.webp";
import worried from "./worried.webp";
import worriedStill from "./worried-still.webp";

export const miraSheets = {
  wave,
  idle,
  thinking,
  excited,
  listening,
  happy,
  worried,
  present,
  proud,
  curious,
  dance,
  surprised,
  wink,
  sleep,
  talking,
};

export type MiraMood = keyof typeof miraSheets;

export const miraStills: Record<MiraMood, { src: string }> = {
  wave: waveStill,
  idle: idleStill,
  thinking: thinkingStill,
  excited: excitedStill,
  listening: listeningStill,
  happy: happyStill,
  worried: worriedStill,
  present: presentStill,
  proud: proudStill,
  curious: curiousStill,
  dance: danceStill,
  surprised: surprisedStill,
  wink: winkStill,
  sleep: sleepStill,
  talking: talkingStill,
};

/** One frame of a sheet. */
export const miraCell = { width: idle.width / 8, height: idle.height / 6 };
