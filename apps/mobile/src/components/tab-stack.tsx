import { Stack } from "expo-router";
import { Platform } from "react-native";
import { useColors } from "@/lib/theme";
import { hasGlass } from "./glass";

/**
 * The stack inside each tab, with the phone's own header: a large title that shrinks as the list scrolls. On
 * iOS 26 the system draws its buttons and menus in Liquid Glass by itself, as long as the header gets no
 * background from us; older iPhones get the frosted bar they know.
 */
export function TabStack() {
  const colors = useColors();
  return (
    <Stack
      screenOptions={{
        headerLargeTitleEnabled: true,
        headerTintColor: colors.primary,
        headerTitleStyle: { color: colors.foreground },
        headerLargeTitleStyle: { color: colors.foreground },
        headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.background },
        ...(Platform.OS === "ios" && !hasGlass
          ? { headerTransparent: true, headerBlurEffect: "systemChromeMaterial" as const }
          : {}),
        ...(Platform.OS === "android" ? { headerStyle: { backgroundColor: colors.background } } : {}),
      }}
    />
  );
}
