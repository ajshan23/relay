import { router } from "expo-router";
import { ChevronLeft, type LucideIcon } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/lib/theme";
import { Text } from "./text";

const back = () => (router.canGoBack() ? router.back() : router.replace("/"));

/** A round button in a screen's top corner. */
export function RoundButton({
  icon: Icon,
  label,
  size = 18,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  size?: number;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 42,
        height: 42,
        borderRadius: 21,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? colors.border : colors.muted,
      })}
    >
      <Icon
        size={size}
        color={colors.foreground}
        style={Icon === ChevronLeft ? { marginLeft: -2 } : undefined}
      />
    </Pressable>
  );
}

/** A screen over the tabs: a way back, its name, and what it's about. */
export function Page({ title, end, children }: { title?: string; end?: ReactNode; children: ReactNode }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingTop: Math.max(insets.top, 12) + 4,
          paddingHorizontal: 14,
          paddingBottom: 8,
        }}
      >
        <RoundButton icon={ChevronLeft} label="Back" size={24} onPress={back} />
        <View style={{ flex: 1 }}>
          {title ? (
            <Text size="title" weight="semibold" accessibilityRole="header" numberOfLines={1}>
              {title}
            </Text>
          ) : null}
        </View>
        {end}
      </View>
      {children}
    </View>
  );
}
