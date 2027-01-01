import { listTime } from "@relay/core/inbox-format";
import type { CallEntry } from "@relay/core/inbox-types";
import { router } from "expo-router";
import { ChevronRight, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Play } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, FlatList, Pressable, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { Chip } from "@/components/chip";
import { Page } from "@/components/page";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { useCallLog } from "@/lib/call-log";
import { callLine } from "@/lib/call-words";
import { useBranch, useMe } from "@/lib/me";
import { useColors } from "@/lib/theme";

/** Every voice call of the branch this person may see, and the missed ones by themselves. */
export default function Calls() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { branch } = useBranch();
  const [show, setShow] = useState<"all" | "missed">("all");
  const log = useCallLog(branch?.id ?? "", show);
  const [refreshing, setRefreshing] = useState(false);
  const calls = (log.data?.pages ?? []).flatMap((p) => p.calls);
  return (
    <Page title="Calls">
      <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 18, paddingTop: 4, paddingBottom: 8 }}>
        <Chip label="All" selected={show === "all"} onPress={() => setShow("all")} />
        <Chip label="Missed" selected={show === "missed"} onPress={() => setShow("missed")} />
      </View>
      <FlatList
        data={calls}
        keyExtractor={(c) => c.id}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 24 }}
        renderItem={({ item }) => <CallRow call={item} />}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (log.hasNextPage && !log.isFetchingNextPage) void log.fetchNextPage();
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={colors.mutedForeground}
            onRefresh={async () => {
              setRefreshing(true);
              await log.refetch();
              setRefreshing(false);
            }}
          />
        }
        ListEmptyComponent={
          log.isPending ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
          ) : log.error ? (
            <View style={{ gap: 16, padding: 24 }}>
              <Text color="mutedForeground">{errorText(log.error)}</Text>
              <Button label="Try again" kind="outline" onPress={() => void log.refetch()} />
            </View>
          ) : (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 34 }}>
              <Phone size={34} color={colors.mutedForeground} />
              <Text align="center" color="mutedForeground">
                {show === "missed"
                  ? "No missed calls."
                  : "No voice calls yet. Customers can call your WhatsApp number when calls are on for it: on the website, in Settings, Channels."}
              </Text>
            </View>
          )
        }
      />
    </Page>
  );
}

function CallRow({ call: c }: { call: CallEntry }) {
  const colors = useColors();
  const me = useMe().data?.user.id;
  const { words, missed } = callLine(c, me);
  const Icon = missed ? PhoneMissed : c.direction === "outbound" ? PhoneOutgoing : PhoneIncoming;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${c.chat.title}. ${words}. ${listTime(c.at)}${c.kept ? ". Recorded" : ""}`}
      onPress={() =>
        c.canOpen
          ? router.push({ pathname: "/call/[id]", params: { id: c.id } })
          : router.push({
              pathname: "/chat/[id]",
              params: {
                id: c.chat.id,
                ...(c.messageId ? { message: c.messageId } : {}),
                at: String(Date.now()),
              },
            })
      }
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        paddingHorizontal: 18,
        paddingVertical: 10,
        backgroundColor: pressed ? colors.muted : "transparent",
      })}
    >
      <Avatar name={c.chat.title} size={48} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text weight="medium" color={missed ? "destructive" : "foreground"} numberOfLines={1}>
          {c.chat.title}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Icon size={14} color={missed ? colors.destructive : colors.mutedForeground} />
          <Text size="small" color="mutedForeground" numberOfLines={1} style={{ flexShrink: 1 }}>
            {words}
          </Text>
          {c.kept ? (
            <View
              style={{
                width: 18,
                height: 18,
                borderRadius: 9,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: colors.accent,
              }}
            >
              <Play size={9} color={colors.accentForeground} fill={colors.accentForeground} />
            </View>
          ) : null}
        </View>
      </View>
      <Text size="caption" color="mutedForeground">
        {listTime(c.at)}
      </Text>
      <ChevronRight size={17} color={colors.mutedForeground} />
    </Pressable>
  );
}
