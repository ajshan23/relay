import type { ReactNode } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useColors } from "@/lib/theme";
import { Text } from "./text";

/** A few choices that slide up from the bottom. Press outside to leave it as it was. */
export function Sheet({
  title,
  open,
  onClose,
  children,
}: {
  title: string;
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
          maxHeight: "70%",
          backgroundColor: colors.background,
          paddingTop: 18,
          paddingBottom: insets.bottom + 12,
        }}
      >
        <Text
          size="heading"
          weight="semibold"
          accessibilityRole="header"
          style={{ paddingHorizontal: 20, paddingBottom: 8 }}
        >
          {title}
        </Text>
        <ScrollView>{children}</ScrollView>
      </View>
    </Modal>
  );
}
