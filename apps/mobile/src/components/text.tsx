import { Text as NativeText, type TextProps } from "react-native";
import { type Colors, fonts, useColors } from "@/lib/theme";

const sizes = {
  title: { fontSize: 24, lineHeight: 30, letterSpacing: -0.4 },
  heading: { fontSize: 17, lineHeight: 24, letterSpacing: -0.2 },
  body: { fontSize: 16, lineHeight: 23 },
  small: { fontSize: 14, lineHeight: 20 },
} as const;

/** All words in the app: Inter, in one of four sizes and a token colour. */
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
