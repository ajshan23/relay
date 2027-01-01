import { listTime, previewLine } from "@relay/core/inbox-format";
import type { StarredMessage } from "@relay/core/inbox-types";
import { router, useLocalSearchParams } from "expo-router";
import { Star } from "lucide-react-native";
import { ActivityIndicator, Alert, FlatList, Pressable, View } from "react-native";
import { Avatar } from "@/components/avatar";
import { Button } from "@/components/button";
import { ModalScreen } from "@/components/modal-screen";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { plainWords } from "@/lib/formatted-text";
import { useMe } from "@/lib/me";
import { useStar, useStars } from "@/lib/stars";
import { radius, useColors } from "@/lib/theme";

/** What the team starred, in one chat or in all this person can see. Pressing one goes to its place in the chat. */
export default function Starred() {
  const { chat, title } = useLocalSearchParams<{ chat?: string; title?: string }>();
  const colors = useColors();
  const stars = useStars(chat);
  const rows = (stars.data?.pages ?? []).flatMap((p) => p.stars);
  const open = (m: StarredMessage) =>
    router.dismissTo({
      pathname: "/chat/[id]",
      params: { id: m.chat.id, message: m.id, at: String(Date.now()) },
    });
  return (
    <ModalScreen title="Starred messages" detail={chat ? title : "For your whole team"}>
      <FlatList
        data={rows}
        keyExtractor={(m) => m.id}
        contentContainerStyle={{ gap: 10, paddingHorizontal: 18, paddingTop: 6, paddingBottom: 40 }}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (stars.hasNextPage && !stars.isFetchingNextPage) void stars.fetchNextPage();
        }}
        renderItem={({ item }) => <StarRow star={item} alone={!!chat} onPress={() => open(item)} />}
        ListEmptyComponent={
          stars.isPending ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 30 }} />
          ) : stars.error ? (
            <View style={{ gap: 16, padding: 24 }}>
              <Text color="mutedForeground">{errorText(stars.error)}</Text>
              <Button label="Try again" kind="outline" onPress={() => void stars.refetch()} />
            </View>
          ) : (
            <View style={{ alignItems: "center", gap: 14, paddingHorizontal: 30, paddingTop: 60 }}>
              <Star size={34} color={colors.mutedForeground} />
              <Text align="center" color="mutedForeground">
                Hold a message and press Star to find it here again. Your whole team sees it.
              </Text>
            </View>
          )
        }
      />
    </ModalScreen>
  );
}

function StarRow({
  star: m,
  alone,
  onPress,
}: {
  star: StarredMessage;
  /** All from one chat: its name isn't said again. */
  alone: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  const me = useMe().data?.user;
  const star = useStar(m.chat.id);
  const words = plainWords(previewLine(m.preview, m.chat.kind, me?.name));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${m.chat.title}, ${listTime(m.sentAt)}. ${words}`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 12,
        padding: 14,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: pressed ? colors.border : colors.muted,
      })}
    >
      {alone ? null : (
        <Avatar name={m.chat.title} group={m.chat.kind === "group"} channel={m.chat.channelType} size={40} />
      )}
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
          {alone ? null : (
            <Text size="small" weight="semibold" numberOfLines={1} style={{ flex: 1 }}>
              {m.chat.title}
            </Text>
          )}
          <Text size="caption" color="mutedForeground">
            {listTime(m.sentAt)}
          </Text>
        </View>
        <Text numberOfLines={4}>{words}</Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Unstar"
        hitSlop={10}
        onPress={() =>
          star.mutate(
            { messageId: m.id, starred: false },
            { onError: (err) => Alert.alert("That didn't work", errorText(err)) },
          )
        }
        style={{ alignSelf: "center", width: 32, height: 32, alignItems: "center", justifyContent: "center" }}
      >
        <Star size={19} color={colors.primary} fill={colors.primary} />
      </Pressable>
    </Pressable>
  );
}
