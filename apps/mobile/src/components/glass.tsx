import { BlurView } from "expo-blur";
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";
import type { ReactNode } from "react";
import { Platform, type StyleProp, View, type ViewStyle } from "react-native";
import { fade, useColors, useIsDark } from "@/lib/theme";

/** Apple's Liquid Glass: iOS 26 and later. */
export const hasGlass = Platform.OS === "ios" && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

/**
 * A piece that floats over what scrolls beneath it: real Liquid Glass where the phone has it, frosted on older
 * iPhones (and in `pnpm preview`), and a plain raised surface on Android. Never fade it, or anything
 * around it, in or out: glass doesn't draw while it's partly clear, and may not come back.
 */
export function Glass({
  radius,
  tint,
  interactive = false,
  style,
  children,
}: {
  radius: number;
  /** A colour in the glass, for the one thing on screen that should stand out. */
  tint?: string;
  /** Glass that answers to a finger, for something to press. */
  interactive?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const colors = useColors();
  const isDark = useIsDark();
  const shape: ViewStyle = { borderRadius: radius, borderCurve: "continuous" };
  if (hasGlass)
    return (
      // A new piece when the tint comes or goes: glass keeps the tint it was made with.
      <GlassView
        key={tint ?? "plain"}
        glassEffectStyle="regular"
        tintColor={tint}
        isInteractive={interactive}
        style={[shape, style]}
      >
        {children}
      </GlassView>
    );
  const edge: ViewStyle = {
    borderWidth: 1,
    borderColor: isDark ? "rgba(255, 255, 255, 0.12)" : colors.border,
  };
  if (Platform.OS === "android")
    return (
      <View style={[shape, edge, { backgroundColor: tint ?? colors.card, elevation: 3 }, style]}>
        {children}
      </View>
    );
  return (
    <View style={[shape, { boxShadow: "0 6px 20px rgba(16, 15, 15, 0.10)" }]}>
      <BlurView
        intensity={isDark ? 55 : 45}
        tint={isDark ? "dark" : "light"}
        style={[shape, edge, { overflow: "hidden" }, style]}
      >
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            inset: 0,
            // A browser (`pnpm preview`) would draw this over words and icons; a phone goes by order.
            ...(Platform.OS === "web" ? { zIndex: -1 } : {}),
            backgroundColor: tint ? fade(tint, 0.85) : fade(colors.card, isDark ? 0.5 : 0.62),
          }}
        />
        {children}
      </BlurView>
    </View>
  );
}
