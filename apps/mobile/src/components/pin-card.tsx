import { mapUrl } from "@relay/core/places";
import { MapPin } from "lucide-react-native";
import { Linking, Pressable, View } from "react-native";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** A place, with a look at the map before it's used. */
export function PinCard({
  name,
  address,
  point,
  note,
}: {
  name: string;
  address: string | null;
  point: { latitude: number; longitude: number };
  /** Something to know about it, like how exact it is. */
  note?: string | null;
}) {
  const colors = useColors();
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 14,
        padding: 16,
        borderRadius: radius.xl,
        borderCurve: "continuous",
        backgroundColor: colors.muted,
      }}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.accent,
        }}
      >
        <MapPin size={21} color={colors.accentForeground} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text weight="semibold">{name}</Text>
        <Text size="small" color="mutedForeground">
          {address ?? `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`}
        </Text>
        {note ? (
          <Text size="small" color="warning">
            {note}
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="link"
          hitSlop={8}
          onPress={() => void Linking.openURL(mapUrl(point)).catch(() => undefined)}
          style={{ paddingTop: 6 }}
        >
          <Text size="small" weight="semibold" color="primary">
            See it on the map
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
