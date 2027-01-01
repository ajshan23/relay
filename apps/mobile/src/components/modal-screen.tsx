import { router } from "expo-router";
import { X } from "lucide-react-native";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/lib/theme";
import { Text } from "./text";

/** A screen that comes up over the one before, for one job: its name, a way out, and its button at the bottom. */
export function ModalScreen({
  title,
  detail,
  start,
  children,
  footer,
}: {
  title: string;
  detail?: string | null;
  /** Instead of the cross: a way back inside this screen. */
  start?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  // On an iPhone it's a card that starts below the clock; elsewhere it fills the screen.
  const top = Platform.OS === "ios" ? 16 : Math.max(insets.top, 12) + 8;
  return (
    <KeyboardAvoidingView
      behavior="padding"
      style={{ flex: 1, backgroundColor: colors.background, paddingTop: top }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 18,
          paddingBottom: 12,
        }}
      >
        {start}
        <View style={{ flex: 1 }}>
          <Text size="title" weight="semibold" accessibilityRole="header" numberOfLines={1}>
            {title}
          </Text>
          {detail ? (
            <Text size="small" color="mutedForeground" numberOfLines={1}>
              {detail}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={8}
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
          style={{
            width: 38,
            height: 38,
            borderRadius: 19,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.muted,
          }}
        >
          <X size={20} color={colors.foreground} />
        </Pressable>
      </View>
      <View style={{ flex: 1 }}>{children}</View>
      {footer ? (
        <View style={{ paddingHorizontal: 18, paddingTop: 10, paddingBottom: Math.max(insets.bottom, 14) }}>
          {footer}
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}
