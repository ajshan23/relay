import { Check } from "lucide-react-native";
import { Pressable, View } from "react-native";
import { radius, useColors, useIsDark } from "@/lib/theme";
import { Text } from "./text";

/** The website's tag colours, soft behind the words. Each pair is easy to read in light and dark. */
const light: Record<string, readonly [string, string]> = {
  gray: ["#ededf1", "#4d4d55"],
  violet: ["#ebe4fb", "#5b35b8"],
  blue: ["#dcebfd", "#1a5599"],
  green: ["#dcf2df", "#22682f"],
  amber: ["#fdebd0", "#84500a"],
  red: ["#fde0de", "#9f2a20"],
  pink: ["#fbe3f2", "#8f2969"],
  teal: ["#d5f2ec", "#0b6152"],
};
const dark: typeof light = {
  gray: ["#35353b", "#cfcfd6"],
  violet: ["#33274f", "#cdbbff"],
  blue: ["#1c3350", "#a6cfff"],
  green: ["#1d3a23", "#a4dcae"],
  amber: ["#41300f", "#f3c77c"],
  red: ["#47211d", "#ffb3a8"],
  pink: ["#43203a", "#f5add9"],
  teal: ["#143a32", "#8be0c9"],
};

/** A customer's tag. With `onPress` it's one to choose. */
export function TagPill({
  name,
  colour,
  selected,
  onPress,
}: {
  name: string;
  colour: string;
  selected?: boolean;
  onPress?: () => void;
}) {
  const colors = useColors();
  const pairs = useIsDark() ? dark : light;
  const [background, words] = pairs[colour] ?? pairs.gray ?? [colors.muted, colors.foreground];
  const pill = {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderRadius: radius.full,
    backgroundColor: background,
  } as const;
  if (!onPress)
    return (
      <View style={[pill, { maxWidth: 170, paddingHorizontal: 9, paddingVertical: 2 }]}>
        <Text size="caption" weight="medium" numberOfLines={1} style={{ color: words }}>
          {name}
        </Text>
      </View>
    );
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={name}
      accessibilityState={{ checked: !!selected }}
      hitSlop={{ top: 5, bottom: 5 }}
      onPress={onPress}
      style={({ pressed }) => [
        pill,
        {
          height: 36,
          paddingHorizontal: 14,
          borderWidth: 1.5,
          borderColor: selected ? words : "transparent",
          transform: [{ scale: pressed ? 0.96 : 1 }],
        },
      ]}
    >
      {selected ? <Check size={15} color={words} strokeWidth={3} /> : null}
      <Text size="small" weight="medium" style={{ color: words }}>
        {name}
      </Text>
    </Pressable>
  );
}
