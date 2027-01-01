import * as Haptics from "expo-haptics";
import { Reply } from "lucide-react-native";
import type { ReactNode } from "react";
import { Platform, View } from "react-native";
import {
  GestureDetector,
  useCompetingGestures,
  useLongPressGesture,
  usePanGesture,
} from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useColors } from "@/lib/theme";

/** How far to pull before it counts. */
const ENOUGH = 56;
const tap = () => {
  if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
};

/** A message that can be held for more, and pulled to the right to answer it. */
export function SwipeRow({
  onHold,
  onReply,
  children,
}: {
  onHold?: () => void;
  onReply?: () => void;
  children: ReactNode;
}) {
  const colors = useColors();
  const x = useSharedValue(0);
  const ready = useSharedValue(false);
  const hold = useLongPressGesture({
    enabled: !!onHold,
    minDuration: 320,
    runOnJS: true,
    onActivate: () => {
      tap();
      onHold?.();
    },
  });
  const reply = () => onReply?.();
  const pull = usePanGesture({
    enabled: !!onReply,
    // Only a clear pull to the right; up and down stays scrolling. The screen's left edge is for going back.
    activeOffsetX: 18,
    failOffsetX: -10,
    failOffsetY: [-12, 12],
    hitSlop: { left: -26 },
    onUpdate: (e) => {
      "worklet";
      x.value = Math.max(0, Math.min(ENOUGH + 24, e.translationX - 18));
      const now = x.value >= ENOUGH;
      if (now && !ready.value) scheduleOnRN(tap);
      ready.value = now;
    },
    onFinalize: () => {
      "worklet";
      if (ready.value) scheduleOnRN(reply);
      ready.value = false;
      x.value = withSpring(0, { damping: 26, stiffness: 260, overshootClamping: true });
    },
  });
  const both = useCompetingGestures(hold, pull);
  const moved = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const sign = useAnimatedStyle(() => ({
    opacity: Math.min(1, x.value / ENOUGH),
    transform: [{ scale: 0.6 + 0.4 * Math.min(1, x.value / ENOUGH) }],
  }));
  if (!onHold && !onReply) return <>{children}</>;
  return (
    <GestureDetector gesture={both}>
      <View>
        <Animated.View
          pointerEvents="none"
          style={[{ position: "absolute", left: 8, top: 0, bottom: 0, justifyContent: "center" }, sign]}
        >
          <View
            style={{
              width: 34,
              height: 34,
              borderRadius: 17,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: colors.accent,
            }}
          >
            <Reply size={18} color={colors.accentForeground} />
          </View>
        </Animated.View>
        <Animated.View style={moved}>{children}</Animated.View>
      </View>
    </GestureDetector>
  );
}
