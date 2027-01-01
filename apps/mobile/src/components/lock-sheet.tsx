import { useQuery } from "@tanstack/react-query";
import { Check } from "lucide-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";
import { unlockName } from "@/lib/device-lock";
import { useLock } from "@/lib/lock";
import { LOCK_AFTER } from "@/lib/lock-rules";
import { useColors } from "@/lib/theme";
import { Row } from "./rows";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** Whether Relay locks on this phone, and how soon. */
export function LockSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const colors = useColors();
  const { setting, change } = useLock();
  const [busy, setBusy] = useState(false);
  // It can be set up in the phone's settings meanwhile.
  const name = useQuery({ queryKey: ["unlock-name"], queryFn: unlockName, enabled: open, staleTime: 0 }).data;
  const choices = [{ seconds: null, label: "Off" }, ...LOCK_AFTER];
  return (
    <Sheet title="Lock Relay" open={open} onClose={onClose}>
      <Text size="small" color="mutedForeground" style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
        {name === null
          ? "This phone has no code yet. Set one in the phone's settings first, then lock Relay here."
          : `Relay then opens only with ${name ?? "Face ID or the phone's code"}, when you come back to it.`}
      </Text>
      <View style={{ opacity: name === null ? 0.45 : 1 }} pointerEvents={name === null ? "none" : "auto"}>
        {choices.map((c) => {
          const on = (setting?.after ?? null) === c.seconds;
          return (
            <Row
              key={c.label}
              title={c.label}
              selected={on}
              end={on ? <Check size={20} color={colors.primary} /> : null}
              onPress={() => {
                if (busy || on) return;
                setBusy(true);
                change(c.seconds === null ? null : { after: c.seconds })
                  .then(
                    (done) => done && onClose(),
                    () =>
                      Alert.alert("That didn't work", "Your phone couldn't check who you are. Try again."),
                  )
                  .finally(() => setBusy(false));
              }}
            />
          );
        })}
      </View>
    </Sheet>
  );
}
