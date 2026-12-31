import { listTime, members, previewLine } from "@relay/core/inbox-format";
import type { ConversationRow } from "@relay/core/inbox-types";
import { Sparkles } from "lucide-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";
import { useColors } from "@/lib/theme";
import { Avatar } from "./avatar";
import { Tag } from "./tag";
import { Text } from "./text";

/** One chat in the list: who, what was said last, when, how many unread, and who answers. */
export const ChatRow = memo(function ChatRow({
  row,
  me,
  showChannel,
  onPress,
}: {
  row: ConversationRow;
  me: { id: string; name: string } | undefined;
  /** With one channel its name says nothing. */
  showChannel: boolean;
  onPress: (id: string) => void;
}) {
  const colors = useColors();
  const unread = row.unreadCount > 0;
  const time = listTime(row.activityAt);
  const preview = previewLine(row.preview, row.kind, me?.name);
  const about = [
    showChannel ? row.channelName : null,
    row.kind === "group" && row.participantCount !== null ? members(row.participantCount) : null,
    row.status === "closed" ? "Closed" : null,
    row.assignee ? (row.assignee.id === me?.id ? "Yours" : row.assignee.name) : null,
  ].filter(Boolean);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[row.title, unread ? `${row.unreadCount} unread` : null, preview, time]
        .filter(Boolean)
        .join(", ")}
      onPress={() => onPress(row.id)}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 11,
        backgroundColor: pressed ? colors.muted : "transparent",
      })}
    >
      <Avatar name={row.title} group={row.kind === "group"} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
          <Text weight={unread ? "semibold" : "medium"} numberOfLines={1} style={{ flex: 1 }}>
            {row.title}
          </Text>
          <Text
            size="tiny"
            weight={unread ? "medium" : "regular"}
            color={unread ? "primary" : "mutedForeground"}
          >
            {time}
          </Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text
            size="small"
            color={unread ? "foreground" : "mutedForeground"}
            numberOfLines={1}
            style={{ flex: 1 }}
          >
            {preview.replace(/\s+/g, " ")}
          </Text>
          {unread ? (
            <View
              style={{
                minWidth: 20,
                height: 20,
                borderRadius: 10,
                paddingHorizontal: 6,
                backgroundColor: colors.primary,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text size="tiny" weight="semibold" color="primaryForeground">
                {row.unreadCount > 99 ? "99+" : row.unreadCount}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <StateTag row={row} />
          {about.length ? (
            <Text size="tiny" color="mutedForeground" numberOfLines={1} style={{ flexShrink: 1 }}>
              {about.join(" · ")}
            </Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
});

/** Who has the chat: the AI agent, a person (the customer is waiting), or nobody is needed. */
function StateTag({ row }: { row: ConversationRow }) {
  const colors = useColors();
  if (row.status !== "open" || row.snoozedUntil) return null;
  if (row.aiState === "ai")
    return (
      <Tag
        tone="ai"
        label={row.aiAgent?.name ?? "AI agent"}
        icon={<Sparkles size={11} color={colors.aiForeground} />}
      />
    );
  if (row.aiState === "needs_you") return <Tag tone="warning" label="Needs you" />;
  if (row.aiState === "done") return <Tag tone="good" label="Handled" />;
  return null;
}
