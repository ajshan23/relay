import { CloudOff } from "lucide-react-native";
import { View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { useOffline } from "@/lib/live";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/**
 * Says so when what's on screen may be old. `behind`: there's a connection, but asking for what's new failed.
 * Nothing while all is well.
 */
export function OfflinePill({ behind = false }: { behind?: boolean }) {
  const colors = useColors();
  const offline = useOffline();
  if (!offline && !behind) return null;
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
          {offline ? "No connection. Trying again…" : "Couldn't load what's new"}
        </Text>
      </View>
    </Animated.View>
  );
}
