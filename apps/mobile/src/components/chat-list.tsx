import { router } from "expo-router";
import { type ReactElement, useCallback, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, Platform, RefreshControl, View } from "react-native";
import { errorText } from "@/lib/api";
import { type ListFilter, useChats } from "@/lib/inbox";
import { useBranch, useMe } from "@/lib/me";
import { useColors } from "@/lib/theme";
import { Button } from "./button";
import { ChatRow } from "./chat-row";
import { Text } from "./text";

/** Chats, a page at a time, under the phone's own header and over its own tab bar. */
export function ChatList({
  filter,
  empty,
  header,
  onRefresh,
}: {
  filter: Omit<ListFilter, "branch">;
  /** Why there may be nothing. */
  empty: string;
  header?: ReactElement;
  onRefresh?: () => Promise<unknown>;
}) {
  const colors = useColors();
  const me = useMe();
  const { branch } = useBranch();
  const chats = useChats({ branch: branch?.id ?? "", ...filter });
  const [refreshing, setRefreshing] = useState(false);

  const rows = useMemo(() => {
    // A chat that moved up between two pages would be in both.
    const seen = new Set<string>();
    return (chats.data?.pages ?? [])
      .flatMap((p) => p.conversations)
      .filter((c) => !seen.has(c.id) && seen.add(c.id));
  }, [chats.data]);
  // The mark on the avatar tells the kinds apart; the name is for two numbers of one kind.
  const showChannel = useMemo(() => {
    const names = new Map<string, Set<string>>();
    for (const r of rows) names.set(r.channelType, (names.get(r.channelType) ?? new Set()).add(r.channelId));
    return [...names.values()].some((ids) => ids.size > 1);
  }, [rows]);
  const open = useCallback((id: string) => router.push({ pathname: "/chat/[id]", params: { id } }), []);

  const error = me.error ?? chats.error;
  return (
    <FlatList
      data={rows}
      keyExtractor={(row) => row.id}
      renderItem={({ item }) => (
        <ChatRow row={item} me={me.data?.user} showChannel={showChannel} onPress={open} />
      )}
      // The system makes room for its large title, its glass and its tab bar.
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ flexGrow: 1, paddingBottom: Platform.OS === "web" ? 110 : 12 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      onEndReachedThreshold={0.6}
      onEndReached={() => {
        if (chats.hasNextPage && !chats.isFetchingNextPage) void chats.fetchNextPage();
      }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          tintColor={colors.mutedForeground}
          onRefresh={async () => {
            setRefreshing(true);
            await Promise.all([me.refetch(), chats.refetch(), onRefresh?.()]);
            setRefreshing(false);
          }}
        />
      }
      ListHeaderComponent={header}
      ListFooterComponent={
        chats.isFetchingNextPage ? (
          <ActivityIndicator color={colors.mutedForeground} style={{ padding: 16 }} />
        ) : undefined
      }
      ListEmptyComponent={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 18, padding: 40 }}>
          {error ? (
            <>
              <Text align="center" color="mutedForeground">
                {errorText(error)}
              </Text>
              <Button
                label="Try again"
                kind="outline"
                onPress={() => void (me.error ? me.refetch() : chats.refetch())}
              />
            </>
          ) : me.isPending || (!!branch && chats.isPending) ? (
            <ActivityIndicator color={colors.mutedForeground} />
          ) : (
            <Text align="center" color="mutedForeground">
              {branch
                ? empty
                : "You aren't in a branch yet. Ask your team to add you, then pull down to refresh."}
            </Text>
          )}
        </View>
      }
    />
  );
}
