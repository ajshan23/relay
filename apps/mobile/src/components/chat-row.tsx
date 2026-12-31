import { listTime, members, previewLine } from "@relay/core/inbox-format";
import type { ConversationRow } from "@relay/core/inbox-types";
import { CircleCheck, Sparkles } from "lucide-react-native";
import { memo } from "react";
import { Pressable, View } from "react-native";
import { formatText } from "@/lib/formatted-text";
import { radius, useColors } from "@/lib/theme";
import { Avatar } from "./avatar";
import { Tag } from "./tag";
import { Text } from "./text";

const AVATAR = 54;

/**
 * One chat in the list. Who and what was said come first; under it only what needs saying: who answers, or that
 * someone should. Every row is as tall as the next, so the list is calm to scroll.
 */
export const ChatRow = memo(function ChatRow({
  row,
  me,
  showChannel,
  onPress,
}: {
  row: ConversationRow;
  me: { id: string; name: string } | undefined;
  /** The number's name, when there are several of one kind; the mark on the avatar says the rest. */
  showChannel: boolean;
  onPress: (id: string) => void;
}) {
  const colors = useColors();
  const unread = row.unreadCount > 0;
  const time = listTime(row.activityAt);
  // Without WhatsApp's marks: "our new clinic", not "our *new clinic*".
  const preview = formatText(previewLine(row.preview, row.kind, me?.name))
    .map((p) => p.text)
    .join("")
    .replace(/\s+/g, " ");
  const state = row.status === "open" && !row.snoozedUntil ? row.aiState : null;
  const about = [
    state === "done" ? "Handled" : null,
    row.kind === "group" && row.participantCount !== null ? members(row.participantCount) : null,
    row.status === "closed" ? "Closed" : null,
    row.assignee ? (row.assignee.id === me?.id ? "Yours" : row.assignee.name) : null,
    showChannel ? row.channelName : null,
  ].filter(Boolean);
  const third = state === "ai" || state === "needs_you" || about.length > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        row.title,
        unread ? `${row.unreadCount} unread` : null,
        state === "needs_you" ? "needs you" : state === "ai" ? `${row.aiAgent?.name} is answering` : null,
        preview,
        time,
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={() => onPress(row.id)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 14,
        marginHorizontal: 8,
        paddingHorizontal: 10,
        paddingVertical: 10,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: pressed ? colors.muted : "transparent",
      })}
    >
      <Avatar name={row.title} group={row.kind === "group"} channel={row.channelType} size={AVATAR} />
      <View style={{ flex: 1, gap: 3, minHeight: 64, justifyContent: "center" }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
          <Text weight="semibold" numberOfLines={1} style={{ flex: 1, letterSpacing: -0.2 }}>
            {row.title}
          </Text>
          <Text
            size="caption"
            weight={unread ? "semibold" : "regular"}
            color={unread ? "primary" : "mutedForeground"}
          >
            {time}
          </Text>
        </View>
        <View style={{ flexDirection: "row", gap: 12 }}>
          <View style={{ flex: 1, gap: 5 }}>
            <Text
              size="small"
              color={unread ? "foreground" : "mutedForeground"}
              numberOfLines={third ? 1 : 2}
            >
              {preview}
            </Text>
            {third ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 19 }}>
                {state === "needs_you" ? <Tag tone="warning" label="Needs you" /> : null}
                {state === "ai" ? (
                  <Tag
                    tone="ai"
                    label={`${row.aiAgent?.name ?? "AI agent"} is answering`}
                    icon={<Sparkles size={11} color={colors.aiForeground} />}
                  />
                ) : null}
                {state === "done" ? <CircleCheck size={13} color={colors.good} /> : null}
                {about.length ? (
                  <Text size="caption" color="mutedForeground" numberOfLines={1} style={{ flexShrink: 1 }}>
                    {about.join(" · ")}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {unread ? (
            <View
              style={{
                minWidth: 22,
                height: 22,
                borderRadius: 11,
                paddingHorizontal: 7,
                backgroundColor: colors.primary,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text size="caption" weight="semibold" color="primaryForeground">
                {row.unreadCount > 99 ? "99+" : row.unreadCount}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
});
