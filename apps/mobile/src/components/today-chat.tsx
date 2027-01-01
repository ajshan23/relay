import { previewLine } from "@relay/core/inbox-format";
import { since } from "@relay/core/numbers";
import { Sparkles } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { plainWords } from "@/lib/formatted-text";
import { useColors } from "@/lib/theme";
import type { TodayChat } from "@/lib/today";
import { type TodayList, whyHere } from "@/lib/today-words";
import { Avatar } from "./avatar";
import { Tag } from "./tag";
import { Text } from "./text";

const TONES = { waiting: "warning", handling: "ai", handled: "good" } as const;

/** A chat on Today: who, how long it waits, what was said last, and why it's here. */
export function TodayChatRow({
  chat,
  list,
  me,
  end,
  onPress,
}: {
  chat: TodayChat;
  list: TodayList;
  me: { id: string; name: string } | undefined;
  /** What can be done with it right here. */
  end?: ReactNode;
  onPress: () => void;
}) {
  const colors = useColors();
  const waiting = list === "waiting";
  const when = waiting ? chat.waitingSince : ((list === "handled" ? chat.closedAt : null) ?? chat.lastAt);
  const time = when ? (waiting ? since(when) : `${since(when)} ago`) : null;
  const words = plainWords(previewLine(chat.preview, "direct", me?.name));
  const why = whyHere(chat, list);
  const who = chat.assignee ? (chat.assignee.id === me?.id ? "Yours" : chat.assignee.name) : null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[chat.title, waiting && time ? `waiting ${time}` : time, why, words, who]
        .filter(Boolean)
        .join(", ")}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 13,
        paddingHorizontal: 16,
        paddingVertical: 12,
        backgroundColor: pressed ? colors.border : "transparent",
      })}
    >
      <Avatar name={chat.title} channel={chat.channelType} size={46} />
      <View style={{ flex: 1, gap: 3 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", gap: 10 }}>
          <Text weight="semibold" numberOfLines={1} style={{ flex: 1, letterSpacing: -0.2 }}>
            {chat.title}
          </Text>
          {time ? (
            <Text
              size="caption"
              weight={waiting ? "semibold" : "regular"}
              color={waiting ? "warning" : "mutedForeground"}
            >
              {time}
            </Text>
          ) : null}
        </View>
        <Text size="small" color="mutedForeground" numberOfLines={1}>
          {words}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingTop: 2 }}>
          <View style={{ flexShrink: 1 }}>
            <Tag
              tone={TONES[list]}
              label={why}
              icon={list === "handling" ? <Sparkles size={12} color={colors.aiForeground} /> : undefined}
            />
          </View>
          {who ? (
            <Text size="caption" color="mutedForeground" numberOfLines={1} style={{ flexShrink: 1 }}>
              {who}
            </Text>
          ) : null}
          <View style={{ flex: 1 }} />
          {end}
        </View>
      </View>
    </Pressable>
  );
}
