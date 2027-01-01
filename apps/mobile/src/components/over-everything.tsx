import type { ReactNode } from "react";
import { Modal, Platform, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";

/** Covers the whole app, sheets and screens that came up over others included. */
export function OverEverything({ children }: { children: ReactNode }) {
  if (Platform.OS === "ios")
    return (
      <FullWindowOverlay>
        <View style={{ position: "absolute", inset: 0 }}>{children}</View>
      </FullWindowOverlay>
    );
  return (
    <Modal
      visible
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      // The back button doesn't open it.
      onRequestClose={() => undefined}
    >
      {children}
    </Modal>
  );
}
