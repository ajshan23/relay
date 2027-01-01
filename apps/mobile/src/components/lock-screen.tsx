import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ask } from "@/lib/ask";
import { signOut } from "@/lib/auth";
import { askOwner } from "@/lib/device-lock";
import { useColors } from "@/lib/theme";
import { Button } from "./button";
import { OverEverything } from "./over-everything";
import { RelayMark } from "./relay-mark";
import { Text } from "./text";

/**
 * In front of everything while the app is locked. While it's only away for a moment it's the same without the
 * buttons, so the phone's list of open apps shows no chats.
 */
export function LockScreen({
  locked,
  away,
  visit,
  onUnlock,
}: {
  locked: boolean;
  away: boolean;
  /** Another number each time somebody comes back. */
  visit: number;
  onUnlock: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [asking, setAsking] = useState(false);
  /** Asked by itself once each visit; after a no they press the button. */
  const asked = useRef<number | null>(null);

  const unlock = useCallback(async () => {
    setAsking(true);
    try {
      if (await askOwner("Open Relay")) onUnlock();
    } catch {
      // The button is still there.
    } finally {
      setAsking(false);
    }
  }, [onUnlock]);

  useEffect(() => {
    if (!locked || away || asked.current === visit) return;
    asked.current = visit;
    void unlock();
  }, [locked, away, visit, unlock]);

  return (
    <OverEverything>
      <View
        accessibilityViewIsModal
        style={{
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          gap: 18,
          paddingHorizontal: 30,
          paddingTop: insets.top,
          paddingBottom: Math.max(insets.bottom, 20),
          backgroundColor: colors.background,
        }}
      >
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 20 }}>
          <RelayMark size={74} />
          {locked ? (
            <Text size="title" weight="semibold" accessibilityRole="header">
              Relay is locked
            </Text>
          ) : null}
        </View>
        {locked ? (
          <View style={{ alignSelf: "stretch", gap: 6 }}>
            <Button label="Unlock" loading={asking} onPress={() => void unlock()} />
            <Button
              label="Sign out"
              kind="plain"
              disabled={asking}
              onPress={() =>
                ask(
                  "Sign out?",
                  "You sign in again with your email. Nothing in Relay is lost.",
                  { yes: "Sign out" },
                  () => void signOut(),
                )
              }
            />
          </View>
        ) : null}
      </View>
    </OverEverything>
  );
}
