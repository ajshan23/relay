import type { InboxView } from "@relay/core/inbox-types";
import { router } from "expo-router";
import { Check, ChevronDown, Search, X } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { ChatRow } from "@/components/chat-row";
import { OfflineBar } from "@/components/offline-bar";
import { Row } from "@/components/rows";
import { Sheet } from "@/components/sheet";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { useChats, useCounts } from "@/lib/inbox";
import { useBranch, useMe } from "@/lib/me";
import { fonts, radius, useColors } from "@/lib/theme";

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

/** What was typed, once the typing stops for a moment. */
function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), 300);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

export default function Chats() {
  const colors = useColors();
  const me = useMe();
  const { branch, branches, choose } = useBranch();
  const [view, setView] = useState<InboxView>("open");
  const [typed, setTyped] = useState("");
  const [picking, setPicking] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const q = useSettled(typed.trim());
  const chats = useChats({ branch: branch?.id ?? "", view, q });
  const counts = useCounts(branch?.id ?? "");

  const rows = useMemo(() => {
    // A chat that moved up between two pages would be in both.
    const seen = new Set<string>();
    return (chats.data?.pages ?? [])
      .flatMap((p) => p.conversations)
      .filter((c) => !seen.has(c.id) && seen.add(c.id));
  }, [chats.data]);
  const showChannel = new Set(rows.map((r) => r.channelId)).size > 1;
  const open = useCallback((id: string) => router.push({ pathname: "/chat/[id]", params: { id } }), []);

  async function refresh() {
    setRefreshing(true);
    await Promise.all([chats.refetch(), counts.refetch()]);
    setRefreshing(false);
  }

  return (
    <SafeAreaView edges={["top"]} style={{ flex: 1, backgroundColor: colors.background }}>
      <View style={{ gap: 12, paddingTop: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16 }}>
          <Text size="title" weight="semibold" accessibilityRole="header" style={{ flex: 1 }}>
            Chats
          </Text>
          {branches.length > 1 && branch ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Branch: ${branch.name}. Change`}
              hitSlop={10}
              onPress={() => setPicking(true)}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "55%" }}
            >
              <Text size="small" weight="medium" color="primary" numberOfLines={1} style={{ flexShrink: 1 }}>
                {branch.name}
              </Text>
              <ChevronDown size={16} color={colors.primary} />
            </Pressable>
          ) : null}
        </View>
        <SearchBox value={typed} onChange={setTyped} />
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingBottom: 10 }}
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
      </View>
      <OfflineBar />
      <FlatList
        data={rows}
        keyExtractor={(row) => row.id}
        renderItem={({ item }) => (
          <ChatRow row={item} me={me.data?.user} showChannel={showChannel} onPress={open} />
        )}
        style={{ borderTopWidth: 1, borderTopColor: colors.border }}
        contentContainerStyle={{ flexGrow: 1, paddingVertical: 4 }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (chats.hasNextPage && !chats.isFetchingNextPage) void chats.fetchNextPage();
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.mutedForeground} />
        }
        ListFooterComponent={
          chats.isFetchingNextPage ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 16 }} />
          ) : undefined
        }
        ListEmptyComponent={
          <Empty
            loading={me.isPending || (!!branch && chats.isPending)}
            error={me.error ?? chats.error}
            onRetry={() => void (me.error ? me.refetch() : chats.refetch())}
            words={
              me.data && !branch
                ? "You aren't in a branch yet. Ask your team to add you, then pull down to refresh."
                : q
                  ? `Nothing found for "${q}".`
                  : (views.find((v) => v.view === view)?.empty ?? "")
            }
          />
        }
      />
      <Sheet title="Branch" open={picking} onClose={() => setPicking(false)}>
        {branches.map((b) => (
          <Row
            key={b.id}
            title={b.name}
            detail={b.role}
            selected={b.id === branch?.id}
            onPress={() => {
              choose(b.id);
              setPicking(false);
            }}
            end={b.id === branch?.id ? <Check size={20} color={colors.primary} /> : null}
          />
        ))}
      </Sheet>
    </SafeAreaView>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const colors = useColors();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        marginHorizontal: 16,
        paddingHorizontal: 12,
        height: 40,
        borderRadius: radius.lg,
        backgroundColor: colors.muted,
      }}
    >
      <Search size={17} color={colors.mutedForeground} />
      <TextInput
        value={value}
        onChangeText={onChange}
        accessibilityLabel="Search chats"
        placeholder="Search name, number or group"
        placeholderTextColor={colors.mutedForeground}
        selectionColor={colors.primary}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        style={{
          flex: 1,
          minWidth: 0,
          height: 40,
          outlineWidth: 0,
          paddingVertical: 0,
          fontFamily: fonts.regular,
          fontSize: 16,
          color: colors.foreground,
        }}
      />
      {value ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear"
          hitSlop={12}
          onPress={() => onChange("")}
        >
          <X size={17} color={colors.mutedForeground} />
        </Pressable>
      ) : null}
    </View>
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
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 34,
        paddingHorizontal: 13,
        borderRadius: radius.full,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.border,
        backgroundColor: selected ? colors.primary : colors.background,
      }}
    >
      <Text size="small" weight="medium" color={selected ? "primaryForeground" : "foreground"}>
        {label}
      </Text>
      {count ? (
        <Text size="tiny" weight="medium" color={selected ? "primaryForeground" : "mutedForeground"}>
          {count}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** An empty list: still loading, what went wrong, or why there's nothing. */
function Empty({
  loading,
  error,
  onRetry,
  words,
}: {
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  words: string;
}) {
  const colors = useColors();
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 36 }}>
      {error ? (
        <>
          <Text align="center" color="destructive">
            {errorText(error)}
          </Text>
          <Button label="Try again" kind="outline" onPress={onRetry} />
        </>
      ) : loading ? (
        <ActivityIndicator color={colors.mutedForeground} />
      ) : (
        <Text align="center" color="mutedForeground">
          {words}
        </Text>
      )}
    </View>
  );
}
