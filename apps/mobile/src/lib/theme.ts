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

/** The colours for the phone's current setting (light or dark). */
export function useColors(): Colors {
  return useColorScheme() === "dark" ? dark : light;
}

/** Chat bubbles: the web's (components/ui/whatsapp/styles/whatsapp.css), which are WhatsApp's own. */
export const bubblesLight = {
  outgoing: "#e7ffdb",
  incoming: "#ffffff",
  textPrimary: "#111b21",
  textSecondary: "#667781",
  read: "#53bdeb",
  delivered: "#8696a0",
};

export const bubblesDark: typeof bubblesLight = {
  outgoing: "#005c4b",
  incoming: "#202c33",
  textPrimary: "#e9edef",
  textSecondary: "#8696a0",
  read: "#53bdeb",
  delivered: "#aebac1",
};

export function useBubbles() {
  return useColorScheme() === "dark" ? bubblesDark : bubblesLight;
}

export const radius = { sm: 4, md: 6, lg: 8, full: 999 } as const;

/** Inter, loaded in app/_layout.tsx. On phones a weight is its own font, so never set fontWeight. */
export const fonts = {
  regular: "Inter_400Regular",
  medium: "Inter_500Medium",
  semibold: "Inter_600SemiBold",
  italic: "Inter_400Regular_Italic",
} as const;
