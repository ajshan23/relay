import { router } from "expo-router";
import { ChevronRight, MessageSquareText, Plus } from "lucide-react-native";
import { ActivityIndicator, FlatList, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/button";
import { Page, RoundButton } from "@/components/page";
import { Text } from "@/components/text";
import { errorText } from "@/lib/api";
import { useBranch } from "@/lib/me";
import { type QuickReply, useQuickReplies } from "@/lib/quick-replies";
import { radius, useColors } from "@/lib/theme";

/** The saved answers of this branch. Who may manage them can add and change them here. */
export default function QuickReplies() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { branch } = useBranch();
  const list = useQuickReplies(branch?.id ?? "", true);
  const canEdit = !!branch?.permissions.includes("quick_replies.manage");
  const add = () => router.push("/quick-reply");
  return (
    <Page
      title="Quick replies"
      end={canEdit ? <RoundButton icon={Plus} label="New quick reply" size={21} onPress={add} /> : null}
    >
      <FlatList
        data={list.data ?? []}
        keyExtractor={(q) => q.id}
        contentContainerStyle={{
          flexGrow: 1,
          gap: 10,
          paddingHorizontal: 18,
          paddingTop: 6,
          paddingBottom: insets.bottom + 24,
        }}
        ListHeaderComponent={
          list.data?.length ? (
            <Text size="small" color="mutedForeground" style={{ paddingHorizontal: 6, paddingBottom: 6 }}>
              In a chat, type / and the shortcut, or press + and Quick reply.
            </Text>
          ) : undefined
        }
        renderItem={({ item }) => <ReplyCard reply={item} canEdit={canEdit} />}
        ListEmptyComponent={
          list.isPending ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ padding: 40 }} />
          ) : list.error ? (
            <View style={{ gap: 16, padding: 8 }}>
              <Text color="mutedForeground">{errorText(list.error)}</Text>
              <Button label="Try again" kind="outline" onPress={() => void list.refetch()} />
            </View>
          ) : (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 18, padding: 24 }}>
              <MessageSquareText size={34} color={colors.mutedForeground} />
              <Text align="center" color="mutedForeground">
                {canEdit
                  ? "Save the answers you give again and again, like your opening hours or the way to you."
                  : "No quick replies yet. Somebody who manages them can add some."}
              </Text>
              {canEdit ? <Button label="Make the first one" onPress={add} /> : null}
            </View>
          )
        }
      />
    </Page>
  );
}

function ReplyCard({ reply: q, canEdit }: { reply: QuickReply; canEdit: boolean }) {
  const colors = useColors();
  const { branches } = useBranch();
  const everywhere = q.branchId === null && branches.length > 1;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${q.title}, slash ${q.shortcut}. ${q.body}`}
      disabled={!canEdit}
      onPress={() => router.push({ pathname: "/quick-reply", params: { id: q.id } })}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        padding: 16,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: pressed ? colors.border : colors.muted,
      })}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text weight="semibold" numberOfLines={1} style={{ flexShrink: 1 }}>
            {q.title}
          </Text>
          <Text size="small" color="primary">
            /{q.shortcut}
          </Text>
        </View>
        <Text size="small" color="mutedForeground" numberOfLines={3}>
          {q.body}
        </Text>
        {everywhere ? (
          <Text size="caption" color="mutedForeground">
            For every branch
          </Text>
        ) : null}
      </View>
      {canEdit ? <ChevronRight size={17} color={colors.mutedForeground} /> : null}
    </Pressable>
  );
}
