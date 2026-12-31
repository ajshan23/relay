import { View } from "react-native";
import { useOffline } from "@/lib/live";
import { useColors } from "@/lib/theme";
import { Text } from "./text";

/** Says so when what's on screen may be old. Nothing while connected. */
export function OfflineBar() {
  const colors = useColors();
  if (!useOffline()) return null;
  return (
    <View
      accessibilityRole="alert"
      style={{ backgroundColor: colors.warningSoft, paddingHorizontal: 16, paddingVertical: 6 }}
    >
      <Text size="small" color="warning" align="center">
        No connection to Relay. Trying again…
      </Text>
    </View>
  );
}
