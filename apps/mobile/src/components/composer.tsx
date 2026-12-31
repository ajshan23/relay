import type { ConversationDetail } from "@relay/core/inbox-types";
import { ArrowUp } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Keyboard, Pressable, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "@/lib/api";
import { draftOf, keepDraft } from "@/lib/drafts";
import { useSend, useTypingSignal } from "@/lib/inbox";
import { replyLock } from "@/lib/message-words";
import { fonts, useColors } from "@/lib/theme";
import { Text } from "./text";

/** Whether the keyboard is up: then it covers the phone's bottom edge, and no room is needed for that. */
function useKeyboardUp() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener("keyboardWillShow", () => setUp(true));
    const shown = Keyboard.addListener("keyboardDidShow", () => setUp(true));
    const hide = Keyboard.addListener("keyboardWillHide", () => setUp(false));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setUp(false));
    return () => {
      show.remove();
      shown.remove();
      hide.remove();
      hidden.remove();
    };
  }, []);
  return up;
}

/** Looks again every half minute, so the box closes when the reply window does. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The reply box, or why nothing can be written here. */
export function Composer({
  detail: d,
  myName,
  onSent,
}: {
  detail: ConversationDetail;
  myName: string;
  onSent: () => void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardUp = useKeyboardUp();
  const now = useNow();
  const id = d.conversation.id;
  const email = d.channel.type === "email";
  const send = useSend(id, { email, myName });
  const typing = useTypingSignal(id);
  const [text, setText] = useState(() => draftOf(id));
  const [error, setError] = useState<string | null>(null);
  const lock = replyLock(d, now);
  const limit = d.capabilities?.maxTextLength ?? 4096;
  const over = !email && text.length > limit;
  const ready = !!text.trim() && !over;

  function change(value: string) {
    setText(value);
    keepDraft(id, value);
    setError(null);
    if (d.conversation.kind === "direct" && !email) typing(value);
  }

  function submit() {
    const reply = text.trim();
    if (!ready) return;
    change("");
    onSent();
    send.mutate(reply, {
      onError: (err) => {
        setError(errorText(err));
        // Give the words back, unless something new was started meanwhile.
        if (!draftOf(id)) {
          setText(reply);
          keepDraft(id, reply);
        }
      },
    });
  }

  const box = {
    paddingBottom: keyboardUp ? 8 : Math.max(insets.bottom, 8),
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  };

  if (lock)
    return (
      <View style={[box, { paddingHorizontal: 20, paddingTop: 12 }]}>
        <Text size="small" color="mutedForeground" align="center">
          {lock}
        </Text>
      </View>
    );

  return (
    <View style={[box, { paddingHorizontal: 10, paddingTop: 8, gap: 6 }]}>
      {error || over ? (
        <Text
          size="small"
          color="destructive"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={{ paddingHorizontal: 6 }}
        >
          {error ? `Not sent. ${error}` : `${text.length - limit} characters too long for this channel.`}
        </Text>
      ) : null}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        <TextInput
          value={text}
          onChangeText={change}
          multiline
          accessibilityLabel={email ? "Write an email reply" : "Write a reply"}
          placeholder={email ? "Write an email reply" : "Write a reply"}
          placeholderTextColor={colors.mutedForeground}
          selectionColor={colors.primary}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 42,
            maxHeight: 132,
            paddingHorizontal: 14,
            paddingTop: 10,
            paddingBottom: 10,
            borderRadius: 21,
            backgroundColor: colors.muted,
            color: colors.foreground,
            fontFamily: fonts.regular,
            fontSize: 16,
            lineHeight: 21,
          }}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Send"
          accessibilityState={{ disabled: !ready }}
          disabled={!ready}
          onPress={submit}
          hitSlop={6}
          style={({ pressed }) => ({
            width: 42,
            height: 42,
            borderRadius: 21,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: ready ? colors.primary : colors.muted,
            opacity: pressed ? 0.75 : 1,
          })}
        >
          <ArrowUp size={21} color={ready ? colors.primaryForeground : colors.mutedForeground} />
        </Pressable>
      </View>
    </View>
  );
}
