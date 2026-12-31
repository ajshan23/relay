import { useColorScheme } from "react-native";

/*
 * The product's colours on the phone: the same names and values as packages/ui/src/styles/globals.css
 * (FlowFlex light and dark). test/theme.test.ts fails when the two drift apart. As on the web, violet-lilac
 * (`ai`) means the AI did it and is never used for anything else.
 */
export const light = {
  background: "#ffffff",
  foreground: "#100f0f",
  card: "#ffffff",
  primary: "#6941c6",
  primaryForeground: "#ffffff",
  muted: "#f5f4f8",
  mutedForeground: "#656565",
  accent: "#f0ebfa",
  accentForeground: "#6941c6",
  destructive: "#b42318",
  border: "#e8e8e8",
  input: "#d5d7da",
  ring: "#874cf4",
  ai: "#ede9fb",
  aiForeground: "#53389e",
  good: "#067a62",
  goodSoft: "#e1f5f0",
  dangerSoft: "#fdece9",
  warning: "#7d6200",
  warningSoft: "#f8f5df",
};

export type Colors = typeof light;

export const dark: Colors = {
  background: "#171717",
  foreground: "#f5f5f5",
  card: "#1f1f1f",
  primary: "#9e76ff",
  primaryForeground: "#150a33",
  muted: "#262626",
  mutedForeground: "#a3a3a3",
  accent: "#2a2140",
  accentForeground: "#d6c8ff",
  destructive: "#ff8a7a",
  border: "#333333",
  input: "#3d3d3d",
  ring: "#9e76ff",
  ai: "#251d3d",
  aiForeground: "#d6c8ff",
  good: "#4fd1b0",
  goodSoft: "#12332c",
  dangerSoft: "#3b1a16",
  warning: "#e6c84f",
  warningSoft: "#33290a",
};

export const useIsDark = () => useColorScheme() === "dark";

/** The colours for the phone's current setting (light or dark). */
export function useColors(): Colors {
  return useIsDark() ? dark : light;
}

/**
 * Chat bubbles. The phone's own look, not the web's WhatsApp green: what the team writes is Relay's purple,
 * what the customer writes is plain, and what the AI agent writes is lilac, so who said it shows at a glance.
 */
export const bubblesLight = {
  ours: { background: "#6941c6", text: "#ffffff", quiet: "rgba(255, 255, 255, 0.76)", link: "#ffffff" },
  theirs: { background: "#ffffff", text: "#100f0f", quiet: "#656565", link: "#5b35b8" },
  ai: { background: "#ddd3fa", text: "#21163f", quiet: "#5d4d88", link: "#5128b0" },
};

export const bubblesDark: typeof bubblesLight = {
  ours: { background: "#6941c6", text: "#ffffff", quiet: "rgba(255, 255, 255, 0.76)", link: "#ffffff" },
  theirs: { background: "#2a292f", text: "#f5f5f5", quiet: "#a8a6b0", link: "#c3adff" },
  ai: { background: "#3a2d63", text: "#f1ecff", quiet: "#bcaee3", link: "#d6c8ff" },
};

/** What a chat is written on, from top to bottom. A little colour, so the glass over it has something to catch. */
const canvasLight = ["#f6f5fa", "#ece7f7"] as const;
const canvasDark = ["#131216", "#1d1829"] as const;

export const useCanvas = () => (useIsDark() ? canvasDark : canvasLight);

export type BubbleColors = (typeof bubblesLight)["ours"];

export const useBubbles = () => (useIsDark() ? bubblesDark : bubblesLight);

/** Soft pairs for people's initials, so faces in a list are easy to tell apart. No violet: that's the AI's. */
const peopleLight = [
  ["#dcebfd", "#1c5fae"],
  ["#d5f2ea", "#0b6b57"],
  ["#fdebd0", "#915608"],
  ["#fde0e4", "#ab2b43"],
  ["#dff1d8", "#3b6e22"],
  ["#d8f0f6", "#13667c"],
  ["#fbe3f2", "#9c2f74"],
  ["#ece7dc", "#6b5836"],
] as const;
const peopleDark = [
  ["#1c3350", "#9ecbff"],
  ["#143a32", "#7fdcc3"],
  ["#41300f", "#f3c77c"],
  ["#472029", "#ffaebb"],
  ["#253a1b", "#aedb95"],
  ["#143844", "#8fd6ea"],
  ["#43203a", "#f5add9"],
  ["#36302a", "#dccaa6"],
] as const;

/** The pair for this name: always the same one. */
export function usePersonColors(name: string): readonly [background: string, words: string] {
  const pairs = useIsDark() ? peopleDark : peopleLight;
  let h = 2_166_136_261;
  for (const ch of name) h = Math.imul(h ^ ch.charCodeAt(0), 16_777_619) >>> 0;
  return pairs[(h >>> 8) % pairs.length] ?? pairs[0];
}

/** The colour with this much of it showing: `fade("#ffffff", 0)` is see-through white, not see-through black. */
export const fade = (hex: string, opacity: number) =>
  `${hex}${Math.round(opacity * 255)
    .toString(16)
    .padStart(2, "0")}`;

/** Rounder than the web, to sit well next to the phone's own glass. Always with `borderCurve: "continuous"`. */
export const radius = { sm: 8, md: 14, lg: 20, xl: 26, full: 999 } as const;

/** Inter, loaded in app/_layout.tsx. On phones a weight is its own font, so never set fontWeight. */
export const fonts = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semibold: "Inter_600SemiBold",
  italic: "Inter_400Regular_Italic",
} as const;
