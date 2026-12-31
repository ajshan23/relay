import type { PushSettings } from "@relay/core/push";
import { Stack } from "expo-router";
import { Check } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Alert, Linking, Platform, ScrollView, Switch, View } from "react-native";
import { Button } from "@/components/button";
import { Row, Rows } from "@/components/rows";
import { Sheet } from "@/components/sheet";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { useBranch } from "@/lib/me";
import { pushErrorText, usePush } from "@/lib/push";
import { useColors } from "@/lib/theme";

const choices: { when: PushSettings["when"]; title: string; detail: string }[] = [
  { when: "all", title: "Every message", detail: "Also when Mira or an automation answers" },
  {
    when: "needed",
    title: "Only when my team is needed",
    detail: "Nobody else answers, or Mira handed over",
  },
  { when: "off", title: "Nothing", detail: "This phone stays quiet" },
];

/** 21:30 as this phone writes it. */
const clock = (minutes: number) =>
  new Date(2027, 0, 1, Math.floor(minutes / 60), minutes % 60).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });

/** The day in half hours, starting with the one that's chosen. */
const halfHours = (first: number) => Array.from({ length: 48 }, (_, i) => (first + i * 30) % 1440);

/** What this phone tells its owner, and when. */
export default function NotificationSettings() {
  const colors = useColors();
  const { branches } = useBranch();
  const { allowed, settings, error, turnOn, change, test } = usePush();
  const [picking, setPicking] = useState<"from" | "to" | null>(null);
  const [tested, setTested] = useState(false);
  const set = (part: Partial<PushSettings>) =>
    change.mutate(part, { onError: (err) => Alert.alert("Not saved", errorText(err)) });

  const toggle = (on: boolean, label: string, onChange: (on: boolean) => void) => (
    <Switch
      value={on}
      onValueChange={onChange}
      accessibilityLabel={label}
      trackColor={{ true: colors.primary, false: colors.input }}
      {...(Platform.OS === "ios" ? {} : { thumbColor: "#ffffff", activeThumbColor: "#ffffff" })}
    />
  );

  return (
    <>
      <Stack.Screen options={{ title: "Notifications", headerLargeTitleEnabled: false }} />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 28,
          paddingHorizontal: 18,
          paddingTop: 14,
          paddingBottom: Platform.OS === "web" ? 120 : 32,
        }}
      >
        {allowed === undefined || (settings === undefined && !error) ? (
          <ActivityIndicator color={colors.mutedForeground} />
        ) : settings === undefined ? (
          <Text color="mutedForeground">{errorText(error)}</Text>
        ) : allowed === "denied" ? (
          <View style={{ gap: 16 }}>
            <Text>
              This phone doesn't let Relay show notifications. Allow them in the phone's settings, then come
              back here.
            </Text>
            <Button label="Open settings" onPress={() => void Linking.openSettings()} />
          </View>
        ) : !settings || allowed === "ask" ? (
          <View style={{ gap: 16 }}>
            <Text>
              Get a notification on this phone when a customer writes, with who it is and what they said.
            </Text>
            <Button
              label="Turn on notifications"
              loading={turnOn.isPending}
              onPress={() =>
                turnOn.mutate(undefined, {
                  onError: (err) => Alert.alert("Notifications aren't on", pushErrorText(err)),
                })
              }
            />
          </View>
        ) : (
          <>
            <Rows title="Tell me about">
              {choices.map((c) => (
                <Row
                  key={c.when}
                  title={c.title}
                  detail={c.detail}
                  selected={settings.when === c.when}
                  onPress={() => set({ when: c.when })}
                  end={
                    settings.when === c.when ? (
                      <Check size={20} color={colors.primary} strokeWidth={2.5} />
                    ) : null
                  }
                />
              ))}
            </Rows>

            {settings.when === "off" ? null : (
              <>
                <Rows title="Quiet hours">
                  <Row
                    title="No sound at night"
                    detail="Messages still wait in your list"
                    end={toggle(!!settings.quiet, "No sound at night", (on) =>
                      set({ quiet: on ? { from: 22 * 60, to: 7 * 60 } : null }),
                    )}
                  />
                  {settings.quiet ? (
                    <Row
                      title="From"
                      onPress={() => setPicking("from")}
                      end={<Text color="primary">{clock(settings.quiet.from)}</Text>}
                    />
                  ) : null}
                  {settings.quiet ? (
                    <Row
                      title="Until"
                      onPress={() => setPicking("to")}
                      end={<Text color="primary">{clock(settings.quiet.to)}</Text>}
                    />
                  ) : null}
                </Rows>

                {branches.length > 1 ? (
                  <Rows title="Branches">
                    {branches.map((b) => (
                      <Row
                        key={b.id}
                        title={b.name}
                        end={toggle(!settings.mutedBranchIds.includes(b.id), b.name, (on) =>
                          set({
                            mutedBranchIds: on
                              ? settings.mutedBranchIds.filter((id) => id !== b.id)
                              : [...settings.mutedBranchIds, b.id],
                          }),
                        )}
                      />
                    ))}
                  </Rows>
                ) : null}

                <Rows title="On the lock screen">
                  <Row
                    title="Show what they wrote"
                    detail={settings.showText ? null : "Notifications only say that they wrote"}
                    end={toggle(settings.showText, "Show what they wrote", (showText) => set({ showText }))}
                  />
                </Rows>
              </>
            )}

            <View style={{ gap: 10 }}>
              <Button
                label={tested ? "Sent. Look at the top of your screen" : "Send a test"}
                kind="quiet"
                loading={test.isPending}
                onPress={() =>
                  test.mutate(undefined, {
                    onSuccess: () => {
                      setTested(true);
                      setTimeout(() => setTested(false), 5_000);
                    },
                    onError: (err) => Alert.alert("The test wasn't sent", errorText(err)),
                  })
                }
              />
              <Text size="caption" color="mutedForeground" align="center">
                You aren't told about a chat that's open on your computer, or that belongs to a teammate.
              </Text>
            </View>
          </>
        )}
      </ScrollView>
      <Sheet
        title={picking === "from" ? "Quiet from" : "Quiet until"}
        open={!!picking && !!settings?.quiet}
        onClose={() => setPicking(null)}
      >
        {halfHours(picking && settings?.quiet ? settings.quiet[picking] : 0).map((minutes) => {
          const on = !!picking && settings?.quiet?.[picking] === minutes;
          return (
            <Row
              key={minutes}
              title={clock(minutes)}
              selected={on}
              onPress={() => {
                if (picking && settings?.quiet) set({ quiet: { ...settings.quiet, [picking]: minutes } });
                setPicking(null);
              }}
              end={on ? <Check size={20} color={colors.primary} strokeWidth={2.5} /> : null}
            />
          );
        })}
      </Sheet>
    </>
  );
}
