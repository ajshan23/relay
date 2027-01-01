import type { InboxView } from "@relay/core/inbox-types";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Phone, SquarePen } from "lucide-react-native";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import { ChatList } from "@/components/chat-list";
import { Chip } from "@/components/chip";
import { ListMenu } from "@/components/list-menu";
import { OfflinePill } from "@/components/offline-pill";
import { useChats, useCounts } from "@/lib/inbox";
import { useBranch } from "@/lib/me";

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
  const row = useRef<ComponentRef<typeof ScrollView>>(null);
  const places = useRef<Partial<Record<InboxView, number>>>({});
  // Today can ask for one of the views. `at` makes the same one twice two requests.
  const { view: asked, at } = useLocalSearchParams<{ view?: InboxView; at?: string }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per request
  useEffect(() => {
    if (!views.some((v) => v.view === asked)) return;
    setView(asked as InboxView);
    const x = places.current[asked as InboxView];
    if (x !== undefined) row.current?.scrollTo({ x: Math.max(0, x - 18), animated: false });
  }, [asked, at]);
  const counts = useCounts(branch?.id ?? "");
  // The same one the list below shows.
  const list = useChats({ branch: branch?.id ?? "", view, q: "" });
  return (
    <>
      <Stack.Screen options={{ title: "Chats" }} />
      <ListMenu
        label="New chat"
        icon="write"
        more={{ title: "Calls", icon: Phone, sf: "phone", onPress: () => router.push("/calls") }}
        choices={
          branch?.permissions.includes("chats.start")
            ? [
                {
                  title: "New chat",
                  icon: SquarePen,
                  sf: "square.and.pencil",
                  onPress: () => router.push("/new-chat"),
                },
              ]
            : []
        }
      />
      <ChatList
        filter={{ view, q: "" }}
        empty={views.find((v) => v.view === view)?.empty ?? ""}
        onRefresh={counts.refetch}
        header={
          <View style={{ gap: 10, paddingBottom: 8 }}>
            <ScrollView
              ref={row}
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 8, paddingHorizontal: 18, paddingTop: 6 }}
            >
              {views.map((v) => (
                <View
                  key={v.view}
                  onLayout={(e) => {
                    const { x } = e.nativeEvent.layout;
                    const first = places.current[v.view] === undefined;
                    places.current[v.view] = x;
                    // Asked for before the row was there.
                    if (first && v.view === asked)
                      row.current?.scrollTo({ x: Math.max(0, x - 18), animated: false });
                  }}
                >
                  <Chip
                    label={v.label}
                    count={v.view === "closed" ? 0 : (counts.data?.[v.view] ?? 0)}
                    selected={v.view === view}
                    onPress={() => setView(v.view)}
                  />
                </View>
              ))}
            </ScrollView>
            <OfflinePill behind={list.isRefetchError} />
          </View>
        }
      />
    </>
  );
}
