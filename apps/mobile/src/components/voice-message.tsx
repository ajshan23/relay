import { Pause, Play } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";
import { ApiError, errorText } from "@/lib/api";
import { minutes } from "@/lib/message-words";
import type { BubbleColors } from "@/lib/theme";
import { nextVoiceRate, seekVoice, toggleVoice, useVoice, voiceRate } from "@/lib/voice-player";
import { Text } from "./text";

/** A recording: play it, press anywhere on the line to go there, and hear it faster. */
export function VoiceMessage({
  id,
  path,
  label,
  seconds,
  wide = false,
  colors,
}: {
  id: string;
  path: string;
  label: string;
  /** Its length, when Relay knows; otherwise once it plays. */
  seconds: number | null;
  /** As wide as its place, outside a bubble. */
  wide?: boolean;
  colors: BubbleColors;
}) {
  const playing = useVoice(id);
  const [width, setWidth] = useState(1);
  const length = playing?.length || seconds || 0;
  const part = playing && length ? Math.min(1, playing.at / length) : 0;
  const Icon = playing?.state === "playing" ? Pause : Play;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        width: wide ? "100%" : 232,
        paddingVertical: 2,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${playing?.state === "playing" ? "Pause" : "Play"}: ${label}`}
        hitSlop={6}
        onPress={() =>
          void toggleVoice(id, path).catch((err) =>
            Alert.alert(
              "It can't be played",
              err instanceof Error && !(err instanceof ApiError) ? err.message : errorText(err),
            ),
          )
        }
        style={({ pressed }) => ({
          width: 42,
          height: 42,
          borderRadius: 21,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.text,
          transform: [{ scale: pressed ? 0.94 : 1 }],
        })}
      >
        {playing?.state === "loading" ? (
          <ActivityIndicator size="small" color={colors.background} />
        ) : (
          <Icon
            size={18}
            color={colors.background}
            fill={colors.background}
            style={Icon === Play ? { marginLeft: 2 } : null}
          />
        )}
      </Pressable>
      <View style={{ flex: 1, gap: 5 }}>
        <Pressable
          accessibilityRole="adjustable"
          accessibilityLabel="Position"
          accessibilityValue={{ min: 0, max: Math.round(length), now: Math.round(playing?.at ?? 0) }}
          hitSlop={{ top: 10, bottom: 10 }}
          onLayout={(e) => setWidth(e.nativeEvent.layout.width || 1)}
          onPress={(e) => seekVoice(id, e.nativeEvent.locationX / width)}
          style={{ height: 14, justifyContent: "center" }}
        >
          <View
            pointerEvents="none"
            style={{ height: 4, borderRadius: 2, backgroundColor: "rgba(127, 127, 127, 0.35)" }}
          >
            <View
              style={{ width: `${part * 100}%`, height: 4, borderRadius: 2, backgroundColor: colors.text }}
            />
          </View>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: part * (width - 12),
              width: 12,
              height: 12,
              borderRadius: 6,
              backgroundColor: colors.text,
            }}
          />
        </Pressable>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
          <Text size="tiny" weight="medium" style={{ color: colors.quiet, fontVariant: ["tabular-nums"] }}>
            {playing && playing.state !== "loading"
              ? `${minutes(playing.at)} / ${minutes(length)}`
              : length
                ? minutes(length)
                : label}
          </Text>
          {playing ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Speed ${voiceRate()}. Change`}
              hitSlop={10}
              onPress={nextVoiceRate}
            >
              <Text size="tiny" weight="semibold" style={{ color: colors.text }}>
                {voiceRate()}×
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
}
