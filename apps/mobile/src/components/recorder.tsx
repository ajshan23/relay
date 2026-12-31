import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { ArrowUp, Trash2 } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { NotAllowed, type Picked } from "@/lib/files";
import { minutes } from "@/lib/message-words";
import { useColors } from "@/lib/theme";
import { stopVoice } from "@/lib/voice-player";
import { Text } from "./text";

/** WhatsApp plays voice messages up to about this long in the chat. */
const LONGEST_S = 5 * 60;

/** Records from the moment it's shown; the arrow sends it, the bin throws it away. */
export function Recorder({
  onDone,
  onCancel,
  onFailed,
}: {
  onDone: (recording: Picked) => void;
  onCancel: () => void;
  onFailed: (err: unknown) => void;
}) {
  const colors = useColors();
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const state = useAudioRecorderState(recorder, 200);
  const [finishing, setFinishing] = useState(false);
  const seconds = state.durationMillis / 1000;
  const ended = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when it's shown
  useEffect(() => {
    let here = true;
    const start = async () => {
      const allowed = await requestRecordingPermissionsAsync();
      if (!allowed.granted)
        throw new NotAllowed("Allow the microphone for Relay in the phone's settings first.");
      stopVoice();
      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      await recorder.prepareToRecordAsync();
      if (here) recorder.record();
    };
    start().catch((err) => here && onFailed(err));
    return () => {
      here = false;
      // Left while recording: nothing is sent, and the microphone goes off.
      if (!ended.current) void end().catch(() => undefined);
    };
  }, []);

  async function end() {
    ended.current = true;
    await recorder.stop();
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false });
  }

  async function finish() {
    if (finishing) return;
    setFinishing(true);
    try {
      await end();
      if (!recorder.uri) throw new Error("no recording");
      const web = recorder.uri.startsWith("blob:");
      onDone({
        uri: recorder.uri,
        name: web ? "voice.webm" : "voice.m4a",
        mimeType: web ? "audio/webm" : "audio/mp4",
        size: null,
      });
    } catch (err) {
      onFailed(err);
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the time is up
  useEffect(() => {
    if (seconds >= LONGEST_S) void finish();
  }, [seconds >= LONGEST_S]);

  return (
    <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Throw the recording away"
        hitSlop={8}
        onPress={() => void end().finally(onCancel)}
        style={{ width: 36, height: 36, alignItems: "center", justifyContent: "center" }}
      >
        <Trash2 size={20} color={colors.destructive} />
      </Pressable>
      <Dot />
      <Text
        weight="medium"
        accessibilityLabel={`Recording, ${minutes(seconds)}`}
        style={{ flex: 1, fontVariant: ["tabular-nums"] }}
      >
        {minutes(seconds)}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Send the voice message"
        disabled={finishing || seconds < 0.5}
        hitSlop={8}
        onPress={() => void finish()}
        style={({ pressed }) => ({
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.primary,
          transform: [{ scale: pressed ? 0.92 : 1 }],
        })}
      >
        {finishing ? (
          <ActivityIndicator size="small" color={colors.primaryForeground} />
        ) : (
          <ArrowUp size={20} strokeWidth={2.6} color={colors.primaryForeground} />
        )}
      </Pressable>
    </View>
  );
}

function Dot() {
  const colors = useColors();
  const seen = useSharedValue(1);
  useEffect(() => {
    seen.value = withRepeat(withTiming(0.25, { duration: 700 }), -1, true);
  }, [seen]);
  const style = useAnimatedStyle(() => ({ opacity: seen.value }));
  return (
    <Animated.View
      style={[{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.destructive }, style]}
    />
  );
}
