import { Bell } from "lucide-react-native";
import { useState } from "react";
import { Alert, Pressable, View } from "react-native";
import { pushErrorText, setAsked, usePush, wasAsked } from "@/lib/push";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** Asks once, in our own words, before the phone asks in its own. Nothing when they've said yes, no or later. */
export function PushPrompt() {
  const colors = useColors();
  const { allowed, settings, turnOn } = usePush();
  const [asked, setAskedNow] = useState(wasAsked);
  if (asked || settings !== null || !allowed || allowed === "denied") return null;
  const done = () => {
    setAsked();
    setAskedNow(true);
  };
  return (
    <View
      style={{
        marginHorizontal: 18,
        marginTop: 4,
        padding: 16,
        gap: 14,
        borderRadius: radius.xl,
        borderCurve: "continuous",
        backgroundColor: colors.muted,
      }}
    >
      <View style={{ flexDirection: "row", gap: 14 }}>
        <View
          style={{
            width: 42,
            height: 42,
            borderRadius: 21,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.primary,
          }}
        >
          <Bell size={20} color={colors.primaryForeground} strokeWidth={2.4} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text weight="semibold">Know when a customer writes</Text>
          <Text size="small" color="mutedForeground">
            Get a notification on this phone. You choose for what, and when it's quiet.
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <PromptButton
          label={turnOn.isPending ? "Turning on" : "Turn on"}
          main
          onPress={() =>
            turnOn.mutate(undefined, {
              onSuccess: done,
              onError: (err) => {
                done();
                Alert.alert("Notifications aren't on", pushErrorText(err));
              },
            })
          }
        />
        <PromptButton label="Not now" onPress={done} />
      </View>
    </View>
  );
}

function PromptButton({
  label,
  main = false,
  onPress,
}: {
  label: string;
  main?: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        flex: 1,
        height: 42,
        borderRadius: 21,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: main ? colors.primary : colors.background,
        transform: [{ scale: pressed ? 0.97 : 1 }],
      })}
    >
      <Text size="small" weight="semibold" color={main ? "primaryForeground" : "foreground"}>
        {label}
      </Text>
    </Pressable>
  );
}
