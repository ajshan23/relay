import type { ReactNode } from "react";
import { View } from "react-native";
import { type Colors, radius, useColors } from "@/lib/theme";
import { Text } from "./text";

const tones = {
  ai: ["ai", "aiForeground"],
  warning: ["warningSoft", "warning"],
  good: ["goodSoft", "good"],
} as const satisfies Record<string, [keyof Colors, keyof Colors]>;

/** A small coloured word. `ai` only for what the AI agent does. */
export function Tag({ tone, label, icon }: { tone: keyof typeof tones; label: string; icon?: ReactNode }) {
  const colors = useColors();
  const [background, words] = tones[tone];
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        maxWidth: 190,
        paddingHorizontal: 8,
        paddingVertical: 1,
        borderRadius: radius.full,
        backgroundColor: colors[background],
      }}
    >
      {icon}
      <Text size="caption" weight="medium" color={words} numberOfLines={1} style={{ flexShrink: 1 }}>
        {label}
      </Text>
    </View>
  );
}
