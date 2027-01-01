import { Pressable } from "react-native";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** One of a few choices in a row, like a view or a number to write from. */
export function Chip({
  label,
  count = 0,
  selected,
  onPress,
}: {
  label: string;
  count?: number;
  selected: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={count ? `${label}, ${count}` : label}
      onPress={onPress}
      hitSlop={{ top: 6, bottom: 6 }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        height: 36,
        paddingHorizontal: 15,
        borderRadius: radius.full,
        backgroundColor: selected ? colors.primary : colors.muted,
        transform: [{ scale: pressed ? 0.96 : 1 }],
      })}
    >
      <Text size="small" weight="medium" color={selected ? "primaryForeground" : "foreground"}>
        {label}
      </Text>
      {count ? (
        <Text size="caption" weight="medium" color={selected ? "primaryForeground" : "mutedForeground"}>
          {count}
        </Text>
      ) : null}
    </Pressable>
  );
}
