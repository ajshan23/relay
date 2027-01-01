import type { Message } from "@relay/core/inbox-types";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import {
  Copy,
  Download,
  Forward,
  Languages,
  type LucideIcon,
  Plus,
  Reply,
  Star,
  StarOff,
} from "lucide-react-native";
import { type ReactNode, useEffect, useState } from "react";
import { BackHandler, Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  ZoomIn,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { canForward, filesIn, wordsOf } from "@/lib/message-words";
import { useColors, useIsDark } from "@/lib/theme";
import { Glass } from "./glass";
import { Text } from "./text";

/** Where a message is on the screen. */
export type Frame = { x: number; y: number; width: number; height: number };

/** The website's six, then others that are easy to reach for in a chat with a customer. */
const quick = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const more = [
  ...["🎉", "👏", "🔥", "😍", "😊", "👌"],
  ...["✅", "💯", "🙌", "💪", "🤝", "👋"],
  ...["😁", "😅", "😉", "😎", "🤔", "👀"],
  ...["🥰", "🤗", "🥳", "🤩", "😇", "😌"],
  ...["😔", "😭", "😕", "😳", "😬", "🤒"],
  ...["✨", "⭐", "💐", "🌹", "🎂", "☕"],
];

/** Whether holding this message offers anything, to somebody who can react, reply or star here. */
export const hasActions = (m: Message, able: boolean) =>
  !m.pending && m.type !== "note" && m.type !== "call" && (able || canForward(m) || !!wordsOf(m));

/** The sizes of WhatsApp's own on an iPhone with iOS 26, so it feels the same under the thumb. */
const GAP = 7;
const SPOT = 44;
const TRAY = 56;
const TRAY_WIDTH = 342;
const PLUS = 38;
const ROW = 44;
const MENU_WIDTH = 252;
const spring = { damping: 19, stiffness: 300, mass: 0.7 };

/**
 * A message that's being held, the way chats on an iPhone do it: it stays where it is, with the reactions on a
 * piece of glass over it and what can be done on another under it. The chat stays in sight behind them, which
 * is also what the glass needs. Nothing here fades: glass doesn't draw while it's partly clear.
 */
export function HeldMessage({
  message: m,
  frame,
  onReact,
  onReply,
  onForward,
  onStar,
  onTranslate,
  onSave,
  onClose,
  children,
}: {
  message: Message;
  frame: Frame;
  /** Given while the channel takes reactions on it. */
  onReact?: (m: Message, emoji: string) => void;
  onReply?: (m: Message) => void;
  onForward: (m: Message) => void;
  /** Given to those who may: a star is the whole team's. */
  onStar?: (m: Message, starred: boolean) => void;
  /** Shows it in this person's language, or hides that again. */
  onTranslate?: { shown: boolean; run: () => void };
  /** Shows its file in the phone's own viewer, which saves and shares it. */
  onSave: (m: Message) => void;
  onClose: () => void;
  /** The message itself, drawn again on top of everything. */
  children: ReactNode;
}) {
  const colors = useColors();
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  const [all, setAll] = useState(false);
  const shown = useSharedValue(0);
  const place = useSharedValue(frame.y);
  const mine = m.reactions.find((r) => r.mine)?.emoji ?? null;
  const words = wordsOf(m);

  const rows: { icon: LucideIcon; label: string; run: () => void }[] = [
    ...(onReply ? [{ icon: Reply, label: "Reply", run: () => onReply(m) }] : []),
    ...(canForward(m) ? [{ icon: Forward, label: "Forward", run: () => onForward(m) }] : []),
    ...(words
      ? [
          {
            icon: Copy,
            label: "Copy",
            run: () => void Clipboard.setStringAsync(words).catch(() => undefined),
          },
        ]
      : []),
    ...(onTranslate
      ? [
          {
            icon: Languages,
            label: onTranslate.shown ? "Hide translation" : "Translate",
            run: onTranslate.run,
          },
        ]
      : []),
    ...(onStar
      ? [
          m.starred
            ? { icon: StarOff, label: "Unstar", run: () => onStar(m, false) }
            : { icon: Star, label: "Star", run: () => onStar(m, true) },
        ]
      : []),
    ...(filesIn(m).length && ["image", "video", "document"].includes(m.type)
      ? [{ icon: Download, label: "Save or share", run: () => onSave(m) }]
      : []),
  ];
  const first = mine && !quick.includes(mine) ? [mine, ...quick.slice(0, 5)] : quick;
  const react = (e: string) => choose(() => onReact?.(m, e === mine ? "" : e));

  // Everything stays between the clock and the home bar. A tall message keeps its size: the menu lies over it.
  const top = Math.max(insets.top, 12) + 6;
  const bottom = screen.height - Math.max(insets.bottom, 12) - 6;
  const trayWidth = all ? SPOT * 6 + 12 : Math.min(TRAY_WIDTH, screen.width - 24);
  const trayHeight = !onReact ? 0 : all ? SPOT * (more.length / 6 + 1) + 12 : TRAY;
  const over = trayHeight ? trayHeight + GAP : 0;
  const menuHeight = all || !rows.length ? 0 : rows.length * ROW + 24;
  const under = menuHeight ? menuHeight + GAP : 0;
  const y = Math.max(top + over, Math.min(frame.y, bottom - under - frame.height));
  const menuTop = Math.min(y + frame.height + GAP, bottom - menuHeight);
  // Both start at the message's own side, and stay whole on the screen.
  const ours = m.direction === "outbound";
  const edge = ours ? screen.width - frame.x - frame.width : frame.x;
  const side = (width: number) => {
    const at = Math.min(edge, screen.width - width - 12);
    return ours ? { right: at } : { left: at };
  };

  useEffect(() => {
    shown.value = withSpring(1, spring);
  }, [shown]);
  useEffect(() => {
    place.value = withSpring(y, { ...spring, overshootClamping: true });
  }, [place, y]);

  function close(then?: () => void) {
    then?.();
    shown.value = withTiming(0, { duration: 130 }, () => scheduleOnRN(onClose));
    place.value = withTiming(frame.y, { duration: 130 });
  }
  function choose(then: () => void) {
    if (Platform.OS !== "web") void Haptics.selectionAsync();
    close(then);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: for as long as it's shown
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      close();
      return true;
    });
    return () => back.remove();
  }, []);

  const dim = useAnimatedStyle(() => ({ opacity: shown.value }));
  const lifted = useAnimatedStyle(() => ({
    transform: [{ translateY: place.value }, { scale: 0.97 + 0.03 * shown.value }],
  }));

  return (
    <View accessibilityViewIsModal style={{ position: "absolute", inset: 0 }}>
      <Animated.View
        style={[
          {
            position: "absolute",
            inset: 0,
            backgroundColor: isDark ? "rgba(0, 0, 0, 0.6)" : "rgba(20, 14, 40, 0.24)",
          },
          dim,
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={() => close()}
        style={{ position: "absolute", inset: 0 }}
      />

      <Animated.View
        pointerEvents="none"
        style={[
          {
            position: "absolute",
            top: 0,
            left: frame.x,
            // As wide as it was, with a hair of room, so no word moves to another line.
            maxWidth: Math.ceil(frame.width) + 0.5,
          },
          lifted,
        ]}
      >
        {children}
      </Animated.View>

      {onReact ? (
        <Grow
          shown={shown}
          from={ours ? "right bottom" : "left bottom"}
          style={{ position: "absolute", ...side(trayWidth), top: y - over }}
        >
          {all ? (
            <Glass radius={30} interactive style={{ padding: 6 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", width: SPOT * 6 }}>
                {[...first, ...more.filter((e) => !first.includes(e))].map((e) => (
                  <Spot key={e} emoji={e} mine={e === mine} onPress={() => react(e)} />
                ))}
              </View>
            </Glass>
          ) : (
            <Glass radius={TRAY / 2} interactive>
              {/* The emoji slide under the plus, which stays. */}
              <View
                style={{
                  width: trayWidth,
                  height: TRAY,
                  paddingRight: 9 + PLUS / 2,
                  borderRadius: TRAY / 2,
                  overflow: "hidden",
                }}
              >
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ alignItems: "center", paddingLeft: 7, paddingRight: PLUS / 2 + 6 }}
                >
                  {[...first, ...more.slice(0, 12).filter((e) => !first.includes(e))].map((e, i) => (
                    <Spot key={e} emoji={e} order={i} mine={e === mine} onPress={() => react(e)} />
                  ))}
                </ScrollView>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="More reactions"
                hitSlop={8}
                onPress={() => setAll(true)}
                style={{
                  position: "absolute",
                  right: 9,
                  top: (TRAY - PLUS) / 2,
                  width: PLUS,
                  height: PLUS,
                  borderRadius: PLUS / 2,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: isDark ? "rgba(74, 74, 78, 0.94)" : "rgba(226, 224, 233, 0.95)",
                }}
              >
                <Plus size={22} color={isDark ? "#d6d5db" : "#5b5866"} />
              </Pressable>
            </Glass>
          )}
        </Grow>
      ) : null}

      {menuHeight ? (
        <Grow
          shown={shown}
          from={ours ? "right top" : "left top"}
          style={{ position: "absolute", ...side(MENU_WIDTH), top: menuTop, width: MENU_WIDTH }}
        >
          <Glass radius={34} interactive style={{ paddingVertical: 12 }}>
            {rows.map((r) => (
              <Pressable
                key={r.label}
                accessibilityRole="button"
                onPress={() => choose(r.run)}
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 15,
                  height: ROW,
                  marginHorizontal: 10,
                  paddingHorizontal: 15,
                  borderRadius: ROW / 2,
                  backgroundColor: pressed ? "rgba(127, 127, 127, 0.22)" : "transparent",
                })}
              >
                <r.icon size={21} strokeWidth={1.9} color={colors.foreground} />
                <Text style={{ fontSize: 17 }}>{r.label}</Text>
              </Pressable>
            ))}
          </Glass>
        </Grow>
      ) : null}
    </View>
  );
}

/** Grows out of the message. Only its size moves. */
function Grow({
  shown,
  from,
  style,
  children,
}: {
  shown: SharedValue<number>;
  from: string;
  style: object;
  children: ReactNode;
}) {
  const grown = useAnimatedStyle(() => ({ transform: [{ scale: 0.35 + 0.65 * shown.value }] }));
  return <Animated.View style={[{ transformOrigin: from }, style, grown]}>{children}</Animated.View>;
}

function Spot({
  emoji,
  order,
  mine = false,
  onPress,
}: {
  emoji: string;
  /** Its place in the row: the first ones pop up one after another. */
  order?: number;
  mine?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={mine ? `Take your ${emoji} away` : `React with ${emoji}`}
      accessibilityState={{ selected: mine }}
      onPress={onPress}
      style={({ pressed }) => ({
        width: SPOT,
        height: SPOT,
        borderRadius: SPOT / 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: mine ? "rgba(127, 127, 127, 0.32)" : "transparent",
        transform: [{ scale: pressed ? 1.25 : 1 }],
      })}
    >
      <Animated.View
        entering={order === undefined || order > 7 ? undefined : ZoomIn.delay(40 + order * 28).duration(190)}
      >
        <Text style={{ fontSize: 30, lineHeight: 38 }} allowFontScaling={false}>
          {emoji}
        </Text>
      </Animated.View>
    </Pressable>
  );
}
