import type { Message } from "@relay/core/inbox-types";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Copy, Reply } from "lucide-react-native";
import { useRef } from "react";
import { Platform, Pressable, View } from "react-native";
import { quoteWords, str } from "@/lib/message-words";
import { useColors } from "@/lib/theme";
import { Choice } from "./choice";
import { Sheet } from "./sheet";
import { Text } from "./text";

/** The website's six. */
const quick = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

/** The words somebody would want to copy; null when there are none. */
const wordsOf = (m: Message) =>
  str(m.content.text) ??
  str(m.content.body) ??
  str(m.content.caption) ??
  str((m.content.media as { caption?: unknown } | undefined)?.caption);

/** What can be done with a message: react, answer it, copy its words. Opened by holding it. */
export function MessageActions({
  message,
  onReact,
  onReply,
  onClose,
}: {
  message: Message | null;
  /** Given while the channel takes reactions on it. */
  onReact?: (m: Message, emoji: string) => void;
  onReply?: (m: Message) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  // What was shown stays while the sheet slides away.
  const last = useRef(message);
  if (message) last.current = message;
  const m = last.current;
  const mine = m?.reactions.find((r) => r.mine)?.emoji ?? null;
  const words = m ? wordsOf(m) : null;
  const done = (then: () => void) => {
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    onClose();
    then();
  };
  return (
    <Sheet
      title="Message"
      open={!!message}
      onClose={onClose}
      header={
        <View style={{ gap: 16, paddingHorizontal: 20, paddingBottom: 10 }}>
          {onReact && m ? (
            <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
              {quick.map((e) => (
                <Pressable
                  key={e}
                  accessibilityRole="button"
                  accessibilityLabel={e === mine ? `Take your ${e} away` : `React with ${e}`}
                  accessibilityState={{ selected: e === mine }}
                  onPress={() => done(() => onReact(m, e === mine ? "" : e))}
                  style={({ pressed }) => ({
                    width: 50,
                    height: 50,
                    borderRadius: 25,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: e === mine ? colors.accent : colors.muted,
                    borderWidth: 2,
                    borderColor: e === mine ? colors.primary : "transparent",
                    transform: [{ scale: pressed ? 1.15 : 1 }],
                  })}
                >
                  <Text style={{ fontSize: 24, lineHeight: 31 }} allowFontScaling={false}>
                    {e}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {m ? (
            <Text size="small" color="mutedForeground" numberOfLines={2}>
              {quoteWords(m)}
            </Text>
          ) : null}
        </View>
      }
    >
      {onReply && m ? <Choice icon={Reply} title="Reply" onPress={() => done(() => onReply(m))} /> : null}
      {words ? (
        <Choice
          icon={Copy}
          title="Copy"
          onPress={() => done(() => void Clipboard.setStringAsync(words).catch(() => undefined))}
        />
      ) : null}
    </Sheet>
  );
}

/** Whether holding this message offers anything. */
export const hasActions = (m: Message, can: { react: boolean; reply: boolean }) =>
  !m.pending && m.type !== "note" && m.type !== "call" && (can.react || can.reply || !!wordsOf(m));
