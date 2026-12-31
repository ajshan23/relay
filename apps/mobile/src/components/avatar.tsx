import { Users } from "lucide-react-native";
import { View } from "react-native";
import { fonts, usePersonColors } from "@/lib/theme";
import { ChannelIcon } from "./channel-icon";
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

/**
 * A person's initials in their own soft colour, or the group sign, with the channel's mark in the corner. The
 * name is always written next to it, so it isn't read out.
 */
export function Avatar({
  name,
  group = false,
  channel,
  size = 54,
}: {
  name: string;
  group?: boolean;
  channel?: string;
  size?: number;
}) {
  const [background, words] = usePersonColors(name);
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: background,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {group ? (
        <Users size={size * 0.44} color={words} />
      ) : (
        <Text
          allowFontScaling={false}
          style={{ fontFamily: fonts.semibold, fontSize: size * 0.35, lineHeight: size * 0.45, color: words }}
        >
          {initials(name)}
        </Text>
      )}
      {channel ? (
        <View style={{ position: "absolute", right: -3, bottom: -2 }}>
          <ChannelIcon type={channel} size={Math.round(size * 0.41)} />
        </View>
      ) : null}
    </View>
  );
}
