import { useMemo } from "react";
import { Linking, Platform, type StyleProp, Text, type TextStyle } from "react-native";
import { formatText } from "@/lib/formatted-text";
import { fonts } from "@/lib/theme";

const mono = Platform.select({ ios: "Menlo", default: "monospace" });

/** Words in a chat: WhatsApp's formatting, and links that open. */
export function FormattedText({
  text,
  style,
  linkColor,
  children,
}: {
  text: string;
  style: StyleProp<TextStyle>;
  linkColor: string;
  /** Goes after the last word. */
  children?: React.ReactNode;
}) {
  const pieces = useMemo(() => formatText(text), [text]);
  return (
    <Text selectable style={style}>
      {pieces.map((p, i) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never move
          key={i}
          accessibilityRole={p.url ? "link" : undefined}
          onPress={p.url ? () => void Linking.openURL(p.url as string).catch(() => undefined) : undefined}
          style={[
            p.style.bold && { fontFamily: fonts.semibold },
            p.style.italic && { fontFamily: fonts.italic },
            p.style.strike && { textDecorationLine: "line-through" },
            p.style.code && { fontFamily: mono, fontSize: 14 },
            p.url ? { color: linkColor, textDecorationLine: "underline" } : null,
          ]}
        >
          {p.text}
        </Text>
      ))}
      {children}
    </Text>
  );
}
