import { CloudOff } from "lucide-react-native";
import { View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useOffline } from "@/lib/live";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** Says so when what's on screen may be old. Nothing while connected. */
export function OfflinePill() {
  const colors = useColors();
  if (!useOffline()) return null;
  return (
    <Animated.View entering={FadeIn} exiting={FadeOut} style={{ alignItems: "center" }}>
      <View
        accessibilityRole="alert"
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 7,
          paddingHorizontal: 14,
          paddingVertical: 7,
          borderRadius: radius.full,
          backgroundColor: colors.warningSoft,
        }}
      >
        <CloudOff size={14} color={colors.warning} />
        <Text size="caption" weight="medium" color="warning">
          No connection. Trying again…
        </Text>
      </View>
    </Animated.View>
  );
}
