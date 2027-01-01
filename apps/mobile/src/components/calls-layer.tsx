import * as Haptics from "expo-haptics";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import {
  ChevronDown,
  type LucideIcon,
  MessageSquareText,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Volume2,
} from "lucide-react-native";
import { type ReactNode, useEffect, useState } from "react";
import { AppState, Platform, Pressable, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { callLength } from "@/lib/call-machine";
import { callProblem, calls, useCalls } from "@/lib/calls";
import { hasLine } from "@/lib/line";
import { forgetCall } from "@/lib/phone-push";
import { startRinging, stopRinging } from "@/lib/ring";
import { stopVoice } from "@/lib/voice-player";
import { Avatar } from "./avatar";
import { OverEverything } from "./over-everything";
import { Text } from "./text";

/** News of a call can get lost, above all while the phone is in a pocket: so it's asked for as well. */
const CHECK_MS = 4_000;
/** How long "Call ended" stays on screen. */
const OVER_MS = 1_600;
// The same by day and night, as a phone's own call screen.
const SKY = ["#33235f", "#17112b", "#0d0a17"] as const;
const GREEN = "#1f9d57";
const RED = "#d93a2f";
const SOFT = "rgba(255, 255, 255, 0.72)";

/** Everything about calls that lies over the app: a ringing call, the one that's going on, and the way back to it. */
export function CallsLayer() {
  const { ringing, live, over } = useCalls();
  const [small, setSmall] = useState(false);
  const top = live ? undefined : ringing[0];
  const ring = !!top;
  const talking = !!live;
  const id = live?.id ?? null;

  // What rang before Relay was opened, or while it was away.
  useEffect(() => {
    if (!hasLine()) return;
    void calls.look();
    const sub = AppState.addEventListener("change", (s) => s === "active" && void calls.look());
    return () => {
      sub.remove();
      // Signed out.
      void calls.hangup();
    };
  }, []);
  useEffect(() => {
    if (!ring) return;
    stopVoice();
    startRinging();
    const timer = setInterval(calls.tidy, 1_000);
    return () => {
      clearInterval(timer);
      stopRinging();
    };
  }, [ring]);
  useEffect(() => {
    if (!talking) return;
    setSmall(false);
    stopVoice();
    const timer = setInterval(() => void calls.check(), CHECK_MS);
    return () => clearInterval(timer);
  }, [talking]);
  useEffect(() => {
    if (id) forgetCall(id);
  }, [id]);
  useEffect(() => {
    if (!over) return;
    const timer = setTimeout(calls.putAway, OVER_MS);
    return () => clearTimeout(timer);
  }, [over]);

  if (live && small)
    return <BackToCall name={live.name} since={live.since} onPress={() => setSmall(false)} />;
  if (live)
    return (
      <Screen
        name={live.name}
        line={
          live.since === null ? (
            { calling: "Calling…", ringing: "Ringing…", connecting: "Connecting…", talking: "" }[live.state]
          ) : (
            <Length since={live.since} />
          )
        }
        onSmaller={{ label: "Use Relay during the call", press: () => setSmall(true) }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignSelf: "stretch" }}>
          <Round
            icon={Volume2}
            label="Speaker"
            on={live.speaker}
            onPress={() => calls.speaker(!live.speaker)}
          />
          <Round
            icon={live.muted ? MicOff : Mic}
            label={live.muted ? "Muted" : "Mute"}
            on={live.muted}
            onPress={() => calls.mute(!live.muted)}
          />
          <Round
            icon={MessageSquareText}
            label="Chat"
            onPress={() => {
              setSmall(true);
              router.navigate({ pathname: "/chat/[id]", params: { id: live.conversationId } });
            }}
          />
          <Round icon={PhoneOff} label="End" color={RED} onPress={() => void calls.hangup()} />
        </View>
      </Screen>
    );
  if (over) return <Screen name={over.name} line={over.words} />;
  if (!top) return null;
  return (
    <Screen
      name={top.contactName}
      above="WhatsApp voice call"
      line={top.channelName ? `On ${top.channelName}` : ""}
      pulse
      onSmaller={{ label: "Stop ringing on this phone", press: () => calls.ignore(top.id) }}
    >
      {ringing.length > 1 ? (
        <Text size="small" align="center" style={{ color: SOFT, paddingBottom: 18 }}>
          {ringing.length - 1} more {ringing.length === 2 ? "call" : "calls"} waiting
        </Text>
      ) : null}
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignSelf: "stretch",
          paddingHorizontal: 30,
        }}
      >
        <Round icon={PhoneOff} label="Decline" color={RED} big onPress={() => void calls.decline(top.id)} />
        <Round
          icon={Phone}
          label="Answer"
          color={GREEN}
          big
          onPress={() => {
            calls.answer(top.id).catch((err) => callProblem("Couldn't answer", err));
          }}
        />
      </View>
    </Screen>
  );
}

function Screen({
  name,
  above,
  line,
  pulse = false,
  onSmaller,
  children,
}: {
  name: string;
  above?: string;
  line: ReactNode;
  pulse?: boolean;
  onSmaller?: { label: string; press: () => void };
  children?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <OverEverything>
      <View
        accessibilityViewIsModal
        style={{
          flex: 1,
          paddingTop: Math.max(insets.top, 16) + 8,
          paddingBottom: Math.max(insets.bottom, 20) + 22,
          paddingHorizontal: 26,
          backgroundColor: SKY[2],
        }}
      >
        <StatusBar style="light" />
        <LinearGradient colors={SKY} style={{ position: "absolute", inset: 0 }} />
        <View style={{ height: 44, alignItems: "flex-start" }}>
          {onSmaller ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={onSmaller.label}
              hitSlop={10}
              onPress={onSmaller.press}
              style={({ pressed }) => ({
                width: 44,
                height: 44,
                marginLeft: -8,
                borderRadius: 22,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: pressed ? "rgba(255, 255, 255, 0.24)" : "rgba(255, 255, 255, 0.12)",
              })}
            >
              <ChevronDown size={25} color="#fff" />
            </Pressable>
          ) : null}
        </View>
        <View
          style={{ flex: 1, alignItems: "center", gap: 8, paddingTop: "18%" }}
          accessibilityLiveRegion="polite"
        >
          <View style={{ marginBottom: pulse ? 36 : 20 }}>
            {pulse ? <Waves /> : null}
            <Avatar name={name} size={132} />
          </View>
          {above ? (
            <Text size="small" weight="medium" style={{ color: SOFT }}>
              {above}
            </Text>
          ) : null}
          <Text
            size="title"
            weight="semibold"
            align="center"
            numberOfLines={2}
            accessibilityRole="header"
            style={{ color: "#fff", fontSize: 30, lineHeight: 37 }}
          >
            {name}
          </Text>
          {typeof line === "string" ? (
            <Text align="center" style={{ color: SOFT }}>
              {line}
            </Text>
          ) : (
            line
          )}
        </View>
        {children}
      </View>
    </OverEverything>
  );
}

/** Two rings that grow out of the picture while it rings. */
function Waves() {
  return (
    <>
      <Wave from={0} />
      <Wave from={0.5} />
    </>
  );
}

function Wave({ from }: { from: number }) {
  const at = useSharedValue(from);
  useEffect(() => {
    at.value = withRepeat(withTiming(from + 1, { duration: 2_200 }), -1);
  }, [at, from]);
  const style = useAnimatedStyle(() => {
    const x = at.value % 1;
    return { opacity: 0.32 * (1 - x), transform: [{ scale: 1 + x * 0.55 }] };
  });
  return (
    <Animated.View
      pointerEvents="none"
      style={[{ position: "absolute", inset: 0, borderRadius: 80, backgroundColor: "#fff" }, style]}
    />
  );
}

/** Ticks by itself, so nothing else is drawn again each second. */
function Length({ since, small = false }: { since: number; small?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Text
      size={small ? "small" : "body"}
      weight={small ? "semibold" : "regular"}
      accessibilityLiveRegion="none"
      style={{ color: small ? "#fff" : SOFT, fontVariant: ["tabular-nums"] }}
    >
      {callLength(now - since)}
    </Text>
  );
}

function Round({
  icon: Icon,
  label,
  color,
  on = false,
  big = false,
  onPress,
}: {
  icon: LucideIcon;
  label: string;
  color?: string;
  /** It's switched on. */
  on?: boolean;
  big?: boolean;
  onPress: () => void;
}) {
  const size = big ? 74 : 62;
  return (
    <View style={{ alignItems: "center", gap: 9, width: 80 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: on }}
        onPress={() => {
          if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
          onPress();
        }}
        style={({ pressed }) => ({
          width: size,
          height: size,
          borderRadius: size / 2,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: color ?? (on ? "#fff" : "rgba(255, 255, 255, 0.16)"),
          transform: [{ scale: pressed ? 0.93 : 1 }],
        })}
      >
        <Icon size={big ? 31 : 26} color={on ? SKY[1] : "#fff"} />
      </Pressable>
      <Text size="caption" weight="medium" importantForAccessibility="no" style={{ color: SOFT }}>
        {label}
      </Text>
    </View>
  );
}

/** While Relay is used during a call: at the edge, where the thumb is. */
function BackToCall({ name, since, onPress }: { name: string; since: number | null; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Back to the call with ${name}`}
      onPress={onPress}
      style={({ pressed }) => ({
        position: "absolute",
        right: 0,
        top: "42%",
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        height: 46,
        paddingLeft: 15,
        paddingRight: 13,
        borderTopLeftRadius: 23,
        borderBottomLeftRadius: 23,
        backgroundColor: GREEN,
        opacity: pressed ? 0.85 : 1,
        boxShadow: "0 4px 14px rgba(0, 0, 0, 0.28)",
      })}
    >
      <Phone size={17} color="#fff" />
      {since === null ? null : <Length since={since} small />}
    </Pressable>
  );
}
