import { Children, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import { radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** A titled box of rows, one under another with a line between. */
export function Rows({ title, children }: { title: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ gap: 8 }}>
      <Text size="small" weight="medium" color="mutedForeground" accessibilityRole="header">
        {title}
      </Text>
      <View
        style={{
          borderRadius: radius.lg,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.card,
          overflow: "hidden",
        }}
      >
        {Children.toArray(children).map((row, i) => (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows of a box never change places
            key={i}
            style={{ borderTopWidth: i ? 1 : 0, borderTopColor: colors.border }}
          >
            {row}
          </View>
        ))}
      </View>
    </View>
  );
}

/** One line in a box: words on the left, something small on the right. Pressable with `onPress`. */
export function Row({
  title,
  detail,
  end,
  onPress,
  selected,
}: {
  title: string;
  detail?: string | null;
  end?: ReactNode;
  onPress?: () => void;
  selected?: boolean;
}) {
  const colors = useColors();
  const content = (
    <>
      <View style={{ flex: 1 }}>
        <Text>{title}</Text>
        {detail ? (
          <Text size="small" color="mutedForeground">
            {detail}
          </Text>
        ) : null}
      </View>
      {end}
    </>
  );
  const layout = {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 10,
  } as const;
  if (!onPress) return <View style={layout}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [layout, pressed && { backgroundColor: colors.muted }]}
    >
      {content}
    </Pressable>
  );
}
