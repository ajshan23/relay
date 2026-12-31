import { Users } from "lucide-react-native";
import { View } from "react-native";
import { fonts, useColors } from "@/lib/theme";
import { Text } from "./text";

/** "Priya Shah" gives "PS", "+91 98450" gives "9". As packages/ui's Person. */
function initials(name: string): string {
  const words = name
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words.slice(0, 1);
  return (
    letters
      .map((w) => (w ? Array.from(w)[0] : ""))
      .join("")
      .toUpperCase() || "?"
  );
}

/** A person's initials, or the group sign. The name is always written next to it, so it isn't read out. */
export function Avatar({ name, group = false, size = 46 }: { name: string; group?: boolean; size?: number }) {
  const colors = useColors();
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: colors.muted,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {group ? (
        <Users size={size * 0.45} color={colors.mutedForeground} />
      ) : (
        <Text
          color="mutedForeground"
          allowFontScaling={false}
          style={{ fontFamily: fonts.medium, fontSize: size * 0.35, lineHeight: size * 0.45 }}
        >
          {initials(name)}
        </Text>
      )}
    </View>
  );
}
