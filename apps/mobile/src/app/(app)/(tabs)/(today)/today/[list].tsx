import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Alert, FlatList, Platform, Pressable, RefreshControl, View } from "react-native";
import { Chip } from "@/components/chip";
import { Text } from "@/components/text";
import { TodayChatRow } from "@/components/today-chat";
import { errorText } from "@/lib/api";
import { useChangeChat, useTakeOver } from "@/lib/inbox";
import { useBranch, useMe } from "@/lib/me";
import { useColors } from "@/lib/theme";
import { type TodayChat, useToday } from "@/lib/today";
import type { TodayList } from "@/lib/today-words";

const LISTS: Record<TodayList, { title: string; empty: string }> = {
  waiting: {
    title: "Waiting for you",
    empty: "No one is waiting. When a customer needs a person, they show up here.",
  },
  handling: {
    title: "AI agent answering",
    empty: "The AI agent isn't answering any chats right now.",
  },
  handled: {
    title: "Done today",
    empty: "Chats the AI agent finished and chats closed today show up here.",
  },
};

const failed = (err: unknown) => Alert.alert("That didn't work", errorText(err));

/** All chats behind one of Today's numbers, with the one thing each list is for. */
export default function TodayChats() {
  const colors = useColors();
  const { list: asked } = useLocalSearchParams<{ list: string }>();
  const list: TodayList = asked === "handling" || asked === "handled" ? asked : "waiting";
  const me = useMe().data?.user;
  const { branch } = useBranch();
  const today = useToday(branch?.id ?? "");
  const [mine, setMine] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const all = today.data?.[list] ?? [];
  const rows = mine && list === "waiting" ? all.filter((c) => c.assignee?.id === me?.id) : all;
  const works = !!branch?.permissions.includes("chats.reply");
  return (
    <>
      <Stack.Screen options={{ title: LISTS[list].title }} />
      <FlatList
        data={rows}
        keyExtractor={(c) => c.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ flexGrow: 1, paddingBottom: Platform.OS === "web" ? 110 : 12 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.mutedForeground}
            onRefresh={async () => {
              setRefreshing(true);
              await today.refetch();
              setRefreshing(false);
            }}
          />
        }
        renderItem={({ item }) => (
          <TodayChatRow
            chat={item}
            list={list}
            me={me}
            onPress={() => router.push({ pathname: "/chat/[id]", params: { id: item.id } })}
            end={
              !works || !me || !branch ? null : list === "waiting" && item.assignee?.id !== me.id ? (
                <TakeIt chat={item} me={me.id} />
              ) : list === "handling" ? (
                <TakeOver chat={item} branch={branch.id} />
              ) : null
            }
          />
        )}
        ListHeaderComponent={
          list === "waiting" && all.length ? (
            <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 18, paddingVertical: 8 }}>
              <Chip label="Everyone's" selected={!mine} onPress={() => setMine(false)} />
              <Chip
                label="Mine"
                count={all.filter((c) => c.assignee?.id === me?.id).length}
                selected={mine}
                onPress={() => setMine(true)}
              />
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          <View style={{ flex: 1, justifyContent: "center", padding: 40 }}>
            {today.isPending ? (
              <ActivityIndicator color={colors.mutedForeground} />
            ) : (
              <Text align="center" color="mutedForeground">
                {today.error && !today.data
                  ? errorText(today.error)
                  : mine && all.length
                    ? "Nobody assigned to you is waiting."
                    : LISTS[list].empty}
              </Text>
            )}
          </View>
        }
      />
    </>
  );
}

function Act({ label, busy, onPress }: { label: string; busy: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy }}
      disabled={busy}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => ({
        height: 30,
        justifyContent: "center",
        paddingHorizontal: 13,
        borderRadius: 15,
        opacity: busy ? 0.5 : 1,
        backgroundColor: pressed ? colors.border : colors.accent,
      })}
    >
      <Text size="caption" weight="semibold" color="accentForeground">
        {label}
      </Text>
    </Pressable>
  );
}

function TakeIt({ chat, me }: { chat: TodayChat; me: string }) {
  const change = useChangeChat(chat.id);
  return (
    <Act
      label="Give it to me"
      busy={change.isPending}
      onPress={() => change.mutate({ assignedUserId: me }, { onError: failed })}
    />
  );
}

function TakeOver({ chat, branch }: { chat: TodayChat; branch: string }) {
  const take = useTakeOver(chat.id, branch);
  return (
    <Act
      label="Take over"
      busy={take.isPending}
      onPress={() => take.mutate(undefined, { onError: failed })}
    />
  );
}
