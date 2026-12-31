import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** A few choices that slide up from the bottom. Press outside to leave it as it was. */
export function Sheet({
  title,
  header,
  open,
  onClose,
  children,
}: {
  title: string;
  /** Instead of the title, for more than words. */
  header?: ReactNode;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={onClose}
        style={{ flex: 1, backgroundColor: "rgba(0, 0, 0, 0.35)" }}
      />
      <View
        accessibilityViewIsModal
        style={{
          maxHeight: "78%",
          backgroundColor: colors.background,
          borderTopLeftRadius: radius.xl,
          borderTopRightRadius: radius.xl,
          borderCurve: "continuous",
          marginTop: -radius.xl,
          paddingTop: 22,
          paddingBottom: insets.bottom + 12,
        }}
      >
        {header ?? (
          <Text
            size="heading"
            weight="semibold"
            accessibilityRole="header"
            style={{ paddingHorizontal: 20, paddingBottom: 8 }}
          >
            {title}
          </Text>
        )}
        <ScrollView>{children}</ScrollView>
      </View>
    </Modal>
  );
}
