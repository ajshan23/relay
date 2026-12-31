import type { LucideIcon } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useColors } from "@/lib/theme";
import { Text } from "./text";

/** One way to go on, in a sheet. */
export function Choice({
  icon: Icon,
  start,
  title,
  detail,
  end,
  selected,
  onPress,
}: {
  icon?: LucideIcon;
  /** Instead of an icon: a person's picture. */
  start?: ReactNode;
  title: string;
  detail?: string | null;
  end?: ReactNode;
  selected?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${title}. ${detail}` : title}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: 20,
        paddingVertical: 10,
        backgroundColor: pressed ? colors.muted : "transparent",
      })}
    >
      {start ?? (
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: 21,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.accent,
          }}
        >
          {Icon ? <Icon size={20} color={colors.accentForeground} /> : null}
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text weight="medium">{title}</Text>
        {detail ? (
          <Text size="small" color="mutedForeground" numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      {end}
    </Pressable>
  );
}
