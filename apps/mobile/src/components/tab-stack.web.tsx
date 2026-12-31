import { router, Stack } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { useColors } from "@/lib/theme";
import { Text } from "./text";

/** `pnpm preview` only: a browser has none of the phone's headers, so this draws a large title like it. */
export function TabStack() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: colors.background },
        header: ({ options, back }) => (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingTop: 58,
              paddingBottom: 10,
              paddingHorizontal: 18,
              backgroundColor: colors.background,
            }}
          >
            {back ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()}>
                <ChevronLeft size={28} color={colors.foreground} style={{ marginLeft: -8, marginRight: 6 }} />
              </Pressable>
            ) : null}
            <Text
              size={back ? "title" : "hero"}
              weight="semibold"
              accessibilityRole="header"
              style={{ flex: 1 }}
            >
              {options.title}
            </Text>
            {options.headerRight?.({ canGoBack: false })}
          </View>
        ),
      }}
    />
  );
}
