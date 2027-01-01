import { clockTime } from "@relay/core/inbox-format";
import type { Message } from "@relay/core/inbox-types";
import { router } from "expo-router";
import { Hand, Lock, type LucideIcon, Phone, PhoneMissed, Play } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { callPermissionWords, callWords, handoffOf, noteText } from "@/lib/message-words";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** What isn't said by either side: calls in the middle of the chat, and notes only the team sees. */

function EventLine({
  message: m,
  label,
  icon: Icon,
  bad,
}: {
  message: Message;
  label: string;
  icon: LucideIcon;
  bad: boolean;
}) {
  const colors = useColors();
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        alignSelf: "center",
        maxWidth: "92%",
        gap: 7,
        marginTop: 14,
        marginBottom: 6,
      }}
    >
      <Icon size={14} color={bad ? colors.destructive : colors.mutedForeground} />
      <Text
        size="caption"
        weight="medium"
        color={bad ? "destructive" : "foreground"}
        style={{ flexShrink: 1 }}
      >
        {label}
      </Text>
      <Text size="caption" color="mutedForeground">
        {clockTime(m.sentAt)}
      </Text>
    </View>
  );
}

export function CallLine({ message: m }: { message: Message }) {
  const { label, missed } = callWords(m);
  const colors = useColors();
  const line = <EventLine message={m} label={label} icon={missed ? PhoneMissed : Phone} bad={missed} />;
  const id = typeof m.content.callId === "string" ? m.content.callId : null;
  const kept = m.attachments.length > 0 || m.content.transcriptReady === true || !!m.content.summary;
  if (!id || !kept) return line;
  return (
    <View style={{ alignItems: "center" }}>
      {line}
      <Pressable
        accessibilityRole="button"
        hitSlop={8}
        onPress={() => router.push({ pathname: "/call/[id]", params: { id } })}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          height: 34,
          paddingHorizontal: 14,
          borderRadius: radius.full,
          backgroundColor: pressed ? colors.border : colors.accent,
        })}
      >
        <Play size={12} color={colors.accentForeground} fill={colors.accentForeground} />
        <Text size="caption" weight="semibold" color="accentForeground">
          Recording and text
        </Text>
      </Pressable>
    </View>
  );
}

/** The answer to "May we call you?". */
export function CallPermissionLine({ message: m }: { message: Message }) {
  return (
    <EventLine
      message={m}
      label={callPermissionWords(m)}
      icon={Phone}
      bad={m.content.response !== "accept"}
    />
  );
}

/** A note, or why the AI agent handed the chat over. */
export function NoteCard({ message: m }: { message: Message }) {
  const colors = useColors();
  const handoff = handoffOf(m);
  const name = m.sender.name ?? (m.senderType === "bot" ? "Automation" : "Teammate");
  const text = handoff ? handoff.summary : noteText(m);
  const Icon = handoff ? Hand : Lock;
  return (
    <View
      style={{
        flexDirection: "row",
        gap: 12,
        marginTop: 14,
        marginBottom: 6,
        padding: 14,
        borderRadius: radius.lg,
        borderCurve: "continuous",
        backgroundColor: colors.warningSoft,
      }}
    >
      <View
        style={{
          width: 32,
          height: 32,
          borderRadius: 16,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.warning,
        }}
      >
        <Icon size={16} color={colors.warningSoft} strokeWidth={2.4} />
      </View>
      <View style={{ flex: 1, gap: 4 }}>
        <Text size="small" weight="semibold">
          {handoff ? handoff.reason || `Handed to the team` : `Note from ${name}`}
        </Text>
        {text ? (
          <Text size="small" selectable>
            {text}
          </Text>
        ) : null}
        <Text size="caption" color="warning" style={{ marginTop: 2 }}>
          {handoff
            ? `${name} handed this ${handoff.call ? "call" : "chat"} over`
            : "Only your team sees this"}
          {` · ${clockTime(m.sentAt)}`}
        </Text>
      </View>
    </View>
  );
}
