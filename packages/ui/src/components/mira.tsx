"use client";

import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "../lib/utils";
import { type MiraMood, miraCell, miraSheets, miraStills } from "../mira/pictures";

export type { MiraMood } from "../mira/pictures";

/*
 * Mira, Relay's mascot, as she guides people: the first day, popups, and places with nothing in them
 * yet. Each gesture is one picture holding every frame in a grid, moved past a window by two CSS
 * animations that cost nothing to run. Every gesture starts and ends in the same pose, so one can follow
 * another. For the agent's own mark in chats and lists use `AgentAvatar`.
 */

const COLS = 8;
const ROWS = 6;
/** 48 frames at 25 a second. */
const LOOP_MS = 1_920;

const heights = { sm: 64, md: 96, lg: 132, xl: 184 } as const;
export type MiraSize = keyof typeof heights;

const reduced = "(prefers-reduced-motion: reduce)";
const useReducedMotion = () =>
  useSyncExternalStore(
    (onChange) => {
      const m = window.matchMedia(reduced);
      m.addEventListener("change", onChange);
      return () => m.removeEventListener("change", onChange);
    },
    () => window.matchMedia(reduced).matches,
    () => true,
  );

/** What she does when somebody clicks her, in turn. */
const pokes: MiraMood[] = ["surprised", "wink", "dance"];

export type MiraProps = {
  mood?: MiraMood;
  size?: MiraSize;
  /** One pose, no movement: for popups and lists, where movement would distract. */
  still?: boolean;
  /** Does the gesture once, then rests. Without it the gesture goes on for as long as it's true. */
  once?: boolean;
  className?: string;
};

/** Mira herself. Decorative: the words beside her say what matters. */
export function Mira({ mood = "idle", size = "md", still = false, once = false, className }: MiraProps) {
  const calm = useReducedMotion() || still;
  const height = heights[size];
  const width = Math.round((height * miraCell.width) / miraCell.height);
  const [resting, setResting] = useState(false);
  const [poke, setPoke] = useState<number | null>(null);
  const poked = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new mood starts from the beginning
  useEffect(() => setResting(false), [mood]);
  const wanted = poke !== null ? (pokes[poke % pokes.length] as MiraMood) : resting ? "idle" : mood;
  // A gesture shows once its picture is here; until then she stays as she was.
  const [shown, setShown] = useState<MiraMood | null>(null);
  useEffect(() => {
    if (calm) return;
    let stale = false;
    const picture = new Image();
    picture.src = miraSheets[wanted].src;
    picture
      .decode()
      .then(() => !stale && setShown(wanted))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [wanted, calm]);

  const box = cn("relative block shrink-0 overflow-hidden select-none", className);
  if (calm || !shown)
    return (
      <span aria-hidden className={box} style={{ height, width }}>
        <img src={miraStills[mood].src} alt="" draggable={false} className="size-full object-contain" />
      </span>
    );
  const turns = poke !== null || once ? 1 : Number.POSITIVE_INFINITY;
  const loop = shown === "idle" && poke === null;
  const count = (n: number) => (loop || turns !== 1 ? "infinite" : String(n));
  return (
    <span
      aria-hidden
      className={cn(box, "cursor-pointer")}
      style={{ height, width }}
      onClick={() => setPoke(poked.current++)}
    >
      <span
        key={`${shown}:${poke ?? ""}`}
        className="block"
        style={{
          height: `${ROWS * 100}%`,
          animation: `mira-rows ${LOOP_MS}ms steps(${ROWS}, jump-none) ${count(1)} both`,
        }}
        onAnimationEnd={(e) => {
          if (e.animationName !== "mira-rows") return;
          // After a surprise she goes back to what she was doing.
          if (poke === null) setResting(true);
          setPoke(null);
        }}
      >
        <img
          src={miraSheets[shown].src}
          alt=""
          draggable={false}
          className="block h-full max-w-none"
          style={{
            width: `${COLS * 100}%`,
            animation: `mira-cols ${LOOP_MS / ROWS}ms steps(${COLS}, jump-none) ${count(ROWS)} both`,
          }}
        />
      </span>
    </span>
  );
}

/** Mira with something to say, in a speech bubble. New words are read out by screen readers. */
export function MiraSays({
  children,
  mood,
  once,
  size = "lg",
  className,
}: MiraProps & { children: ReactNode }) {
  return (
    <div className={cn("flex items-end gap-1", className)}>
      <Mira mood={mood} once={once} size={size} />
      <div
        role="status"
        className={cn(
          "relative min-w-0 rounded-2xl rounded-bl-sm border bg-card px-4 py-2.5 text-left text-sm text-pretty text-card-foreground shadow-sm",
          size === "xl" ? "mb-20" : size === "lg" ? "mb-12" : "mb-5",
        )}
      >
        <span
          key={typeof children === "string" ? children : undefined}
          className="block animate-drop-in motion-reduce:animate-none"
        >
          {children}
        </span>
      </div>
    </div>
  );
}
