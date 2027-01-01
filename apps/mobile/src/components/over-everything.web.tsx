import type { ReactNode } from "react";
import { Modal } from "react-native";

/** `pnpm preview` only: a browser has no window of its own to put over the app. */
export function OverEverything({ children }: { children: ReactNode }) {
  return (
    <Modal visible animationType="none">
      {children}
    </Modal>
  );
}
