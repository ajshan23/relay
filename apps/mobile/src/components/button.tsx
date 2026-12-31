import { ActivityIndicator, Pressable, View } from "react-native";
import { type Colors, radius, useColors } from "@/lib/theme";
import { Glass, hasGlass } from "./glass";
import { Text } from "./text";

/**
 * `primary`: the screen's main action, in tinted glass where the phone has it. `outline`: another way.
 * `quiet`: a soft filled one that doesn't ask for attention. `plain`: words only.
 */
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
  kind?: "primary" | "outline" | "quiet" | "plain";
  tone?: "normal" | "danger";
  loading?: boolean;
  disabled?: boolean;
}) {
  const colors = useColors();
  const off = disabled || loading;
  const color: keyof Colors =
    kind === "primary"
      ? "primaryForeground"
      : tone === "danger"
        ? "destructive"
        : kind === "plain"
          ? "primary"
          : "foreground";
  const height = kind === "plain" ? 44 : 54;
  const shape = {
    minHeight: height,
    paddingHorizontal: 20,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
  } as const;
  const words = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 9 }}>
      {loading ? <ActivityIndicator size="small" color={colors[color]} /> : null}
      <Text weight="semibold" color={disabled ? "mutedForeground" : color}>
        {label}
      </Text>
    </View>
  );
  // Glass can't be faded, so a button that's off is drawn plain.
  const glass = kind === "primary" && hasGlass && !disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: loading }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        { transform: [{ scale: pressed && !glass ? 0.98 : 1 }] },
        glass
          ? null
          : {
              ...shape,
              borderRadius: radius.full,
              borderWidth: kind === "outline" ? 1.5 : 0,
              borderColor: colors.border,
              backgroundColor:
                kind === "plain" || kind === "outline"
                  ? "transparent"
                  : kind === "quiet" || disabled
                    ? tone === "danger" && !disabled
                      ? colors.dangerSoft
                      : colors.muted
                    : colors.primary,
            },
      ]}
    >
      {glass ? (
        <Glass radius={height / 2} tint={colors.primary} interactive style={shape}>
          {words}
        </Glass>
      ) : (
        words
      )}
    </Pressable>
  );
}
