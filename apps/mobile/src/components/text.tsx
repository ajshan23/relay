import { Text as NativeText, type TextProps } from "react-native";
import { type Colors, fonts, useColors } from "@/lib/theme";

const sizes = {
  hero: { fontSize: 32, lineHeight: 38, letterSpacing: -0.9 },
  title: { fontSize: 24, lineHeight: 30, letterSpacing: -0.5 },
  heading: { fontSize: 18, lineHeight: 24, letterSpacing: -0.3 },
  body: { fontSize: 16, lineHeight: 22, letterSpacing: -0.1 },
  small: { fontSize: 15, lineHeight: 20, letterSpacing: -0.1 },
  caption: { fontSize: 13, lineHeight: 17 },
  tiny: { fontSize: 11.5, lineHeight: 15 },
} as const;

/** All words in the app: Inter, in a few sizes and a token colour. */
export function Text({
  size = "body",
  weight = "regular",
  color = "foreground",
  align,
  style,
  ...rest
}: TextProps & {
  size?: keyof typeof sizes;
  weight?: keyof typeof fonts;
  color?: keyof Colors;
  align?: "center" | "right";
}) {
  const colors = useColors();
  return (
    <NativeText
      {...rest}
      style={[sizes[size], { fontFamily: fonts[weight], color: colors[color], textAlign: align }, style]}
    />
  );
}
