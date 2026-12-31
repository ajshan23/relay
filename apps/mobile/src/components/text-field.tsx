import { Eye, EyeOff } from "lucide-react-native";
import { useState } from "react";
import { Pressable, TextInput, type TextInputProps, View } from "react-native";
import { fonts, radius, useColors } from "@/lib/theme";
import { Text } from "./text";

/** A labelled box to type in, with what's wrong underneath. `password` hides the words until asked. */
export function TextField({
  label,
  error,
  password = false,
  style,
  ...input
}: TextInputProps & {
  label: string;
  error?: string | null;
  password?: boolean;
}) {
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  const EyeIcon = shown ? EyeOff : Eye;
  return (
    <View style={{ gap: 8 }}>
      <Text size="small" weight="medium">
        {label}
      </Text>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: 54,
          borderRadius: radius.md,
          borderCurve: "continuous",
          borderWidth: 1.5,
          borderColor: error ? colors.destructive : focused ? colors.primary : colors.muted,
          backgroundColor: colors.muted,
        }}
      >
        <TextInput
          {...input}
          accessibilityLabel={label}
          secureTextEntry={password && !shown}
          placeholderTextColor={colors.mutedForeground}
          selectionColor={colors.primary}
          onFocus={(e) => {
            setFocused(true);
            input.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            input.onBlur?.(e);
          }}
          style={[
            {
              flex: 1,
              // Browsers (`pnpm preview`) give a box its own width and focus ring; phones don't.
              minWidth: 0,
              outlineWidth: 0,
              minHeight: 51,
              paddingHorizontal: 16,
              fontFamily: fonts.regular,
              fontSize: 17,
              color: colors.foreground,
            },
            style,
          ]}
        />
        {password ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={shown ? "Hide password" : "Show password"}
            onPress={() => setShown((s) => !s)}
            style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
          >
            <EyeIcon size={20} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text size="small" color="destructive" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
