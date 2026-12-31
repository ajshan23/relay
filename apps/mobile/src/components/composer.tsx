import type { ConversationDetail } from "@relay/core/inbox-types";
import * as Haptics from "expo-haptics";
import { ArrowUp, CircleAlert, Lock } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Keyboard, Platform, Pressable, TextInput, View } from "react-native";
import Animated, { ZoomIn, ZoomOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "@/lib/api";
import { draftOf, keepDraft } from "@/lib/drafts";
import { useSend, useTypingSignal } from "@/lib/inbox";
import { replyLock } from "@/lib/message-words";
import { fonts, radius, useColors } from "@/lib/theme";
import { Glass } from "./glass";
import { Text } from "./text";

/** Whether the keyboard is up: then it covers the phone's bottom edge, and no room is needed for that. */
function useKeyboardUp() {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const listeners = [
      Keyboard.addListener("keyboardWillShow", () => setUp(true)),
      Keyboard.addListener("keyboardDidShow", () => setUp(true)),
      Keyboard.addListener("keyboardWillHide", () => setUp(false)),
      Keyboard.addListener("keyboardDidHide", () => setUp(false)),
    ];
    return () => {
      for (const l of listeners) l.remove();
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

const HEIGHT = 48;

/** The reply box, floating over the chat, or why nothing can be written here. */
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
    if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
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

  const place = {
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: keyboardUp ? 8 : Math.max(insets.bottom, 12),
    gap: 8,
  };

  if (lock)
    return (
      <View style={place}>
        <Glass
          radius={radius.xl}
          style={{ flexDirection: "row", gap: 12, paddingHorizontal: 18, paddingVertical: 14 }}
        >
          <Lock size={17} color={colors.mutedForeground} style={{ marginTop: 2 }} />
          <Text size="small" style={{ flex: 1 }}>
            {lock}
          </Text>
        </Glass>
      </View>
    );

  return (
    <View style={place}>
      {error || over ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          style={{
            flexDirection: "row",
            gap: 8,
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderRadius: radius.lg,
            borderCurve: "continuous",
            backgroundColor: colors.dangerSoft,
          }}
        >
          <CircleAlert size={16} color={colors.destructive} style={{ marginTop: 2 }} />
          <Text size="small" color="destructive" style={{ flex: 1 }}>
            {error ? `Not sent. ${error}` : `${text.length - limit} characters too long for this channel.`}
          </Text>
        </View>
      ) : null}
      <Glass
        radius={HEIGHT / 2}
        interactive
        style={{ flexDirection: "row", alignItems: "flex-end", minHeight: HEIGHT, paddingRight: 6 }}
      >
        <TextInput
          value={text}
          onChangeText={change}
          multiline
          accessibilityLabel={email ? "Write an email reply" : "Write a reply"}
          placeholder={email ? "Email reply" : "Message"}
          placeholderTextColor={colors.mutedForeground}
          selectionColor={colors.primary}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: HEIGHT,
            maxHeight: 144,
            outlineWidth: 0,
            paddingLeft: 18,
            paddingRight: 8,
            paddingTop: 13,
            paddingBottom: 13,
            color: colors.foreground,
            fontFamily: fonts.regular,
            fontSize: 16.5,
            lineHeight: 22,
          }}
        />
        {text.trim() ? (
          <Animated.View entering={ZoomIn.duration(160)} exiting={ZoomOut.duration(120)}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send"
              accessibilityState={{ disabled: !ready }}
              disabled={!ready}
              onPress={submit}
              hitSlop={8}
              style={({ pressed }) => ({
                width: 36,
                height: 36,
                marginBottom: (HEIGHT - 36) / 2,
                borderRadius: 18,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: ready ? colors.primary : colors.input,
                transform: [{ scale: pressed ? 0.92 : 1 }],
              })}
            >
              <ArrowUp size={20} strokeWidth={2.6} color={colors.primaryForeground} />
            </Pressable>
          </Animated.View>
        ) : null}
      </Glass>
    </View>
  );
}
