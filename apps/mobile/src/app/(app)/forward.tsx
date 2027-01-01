import { router, useLocalSearchParams } from "expo-router";
import { Forward } from "lucide-react-native";
import { View } from "react-native";
import { PickChats } from "@/components/pick-chats";
import { Text } from "@/components/text";
import { useForward } from "@/lib/forward";
import { useMessages } from "@/lib/inbox";
import { canForward, quoteWords } from "@/lib/message-words";
import { radius, useColors } from "@/lib/theme";

const back = () => (router.canGoBack() ? router.back() : router.replace("/chats"));

/** Sends a message on to other chats. */
export default function ForwardMessage() {
  const { chat, message: id } = useLocalSearchParams<{ chat: string; message: string }>();
  const colors = useColors();
  const message = useMessages(chat)
    .data?.pages.flatMap((p) => p.messages)
    .find((m) => m.id === id);
  const forward = useForward();
  return (
    <PickChats
      title="Forward to"
      without={chat}
      ready={!!message && canForward(message)}
      send={async (c) => message && forward(message, c)}
      onDone={back}
      preview={
        message ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: radius.md,
              borderCurve: "continuous",
              backgroundColor: colors.muted,
            }}
          >
            <Forward size={16} color={colors.mutedForeground} />
            <Text size="small" color="mutedForeground" numberOfLines={1} style={{ flex: 1 }}>
              {quoteWords(message)}
            </Text>
          </View>
        ) : null
      }
    />
  );
}
