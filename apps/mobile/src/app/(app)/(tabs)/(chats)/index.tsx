import type { InboxView } from "@relay/core/inbox-types";
import { Stack } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { BranchMenu } from "@/components/branch-menu";
import { ChatList } from "@/components/chat-list";
import { OfflinePill } from "@/components/offline-pill";
import { PushPrompt } from "@/components/push-prompt";
import { Text } from "@/components/text";
import { useCounts } from "@/lib/inbox";
import { useBranch } from "@/lib/me";
import { radius, useColors } from "@/lib/theme";

/** The website's views in the order a phone needs them, with what an empty one says. */
const views: { view: InboxView; label: string; empty: string }[] = [
  { view: "open", label: "Open", empty: "New messages show up here as they arrive." },
  { view: "needs_you", label: "Needs you", empty: "No one is waiting for a person." },
  { view: "mine", label: "Mine", empty: "Nothing is assigned to you." },
  { view: "unassigned", label: "Unassigned", empty: "Every open chat has someone." },
  { view: "ai", label: "With AI agent", empty: "The AI agent isn't answering any chats right now." },
  {
    view: "mentions",
    label: "Mentions",
    empty: "When a teammate mentions you in a note, the chat shows up here.",
  },
  { view: "snoozed", label: "Snoozed", empty: "Snoozed chats wait here and come back on time." },
  { view: "closed", label: "Closed", empty: "Closed chats land here." },
];

export default function Chats() {
  const { branch } = useBranch();
  const [view, setView] = useState<InboxView>("open");
  const counts = useCounts(branch?.id ?? "");
  return (
    <>
      <Stack.Screen options={{ title: "Chats" }} />
      <BranchMenu />
      <ChatList
        filter={{ view, q: "" }}
        empty={views.find((v) => v.view === view)?.empty ?? ""}
        onRefresh={counts.refetch}
        header={
          <View style={{ gap: 10, paddingBottom: 8 }}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingHorizontal: 18, paddingTop: 6 }}
            >
              {views.map((v) => (
                <Chip
                  key={v.view}
                  label={v.label}
                  count={v.view === "closed" ? 0 : (counts.data?.[v.view] ?? 0)}
                  selected={v.view === view}
                  onPress={() => setView(v.view)}
                />
              ))}
            </ScrollView>
            <OfflinePill />
            <PushPrompt />
          </View>
        }
      />
    </>
  );
}

function Chip({
  label,
  count,
  selected,
  onPress,
}: {
  label: string;
  count: number;
  selected: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={count ? `${label}, ${count}` : label}
      onPress={onPress}
      hitSlop={{ top: 6, bottom: 6 }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        height: 36,
        paddingHorizontal: 15,
        borderRadius: radius.full,
        backgroundColor: selected ? colors.primary : colors.muted,
        transform: [{ scale: pressed ? 0.96 : 1 }],
      })}
    >
      <Text size="small" weight="medium" color={selected ? "primaryForeground" : "foreground"}>
        {label}
      </Text>
      {count ? (
        <Text size="caption" weight="medium" color={selected ? "primaryForeground" : "mutedForeground"}>
          {count}
        </Text>
      ) : null}
    </Pressable>
  );
}
