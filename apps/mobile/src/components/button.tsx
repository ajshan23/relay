import { ActivityIndicator, Pressable, View } from "react-native";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** `primary`: the screen's main action. `outline`: another way. `plain`: words only. */
export function Button({
  label,
  onPress,
  kind = "primary",
  tone = "normal",
  loading = false,
  disabled = false,
}: {
  label: string;
  onPress: () => void;
  kind?: "primary" | "outline" | "plain";
  tone?: "normal" | "danger";
  loading?: boolean;
  disabled?: boolean;
}) {
  const colors = useColors();
  const off = disabled || loading;
  const color =
    kind === "primary"
      ? "primaryForeground"
      : tone === "danger"
        ? "destructive"
        : kind === "plain"
          ? "primary"
          : "foreground";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: loading }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: kind === "plain" ? 44 : 50,
        paddingHorizontal: 16,
        paddingVertical: 10,
        borderRadius: radius.lg,
        borderWidth: kind === "outline" ? 1 : 0,
        borderColor: colors.input,
        backgroundColor: kind === "primary" ? colors.primary : "transparent",
        opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
        alignItems: "center",
        justifyContent: "center",
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        {loading ? <ActivityIndicator size="small" color={colors[color]} /> : null}
        <Text weight="semibold" color={color}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}
